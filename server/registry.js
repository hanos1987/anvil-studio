// The action registry. Every control in the UI is a named command here, and
// the PM gets this same list as its tools. Add a command once and both the
// person and the PM can use it.
import * as web from "./web.js";
import { MODES, TOOLS } from "./workspace.js";
import * as scene from "./scene.js";
import * as backend from "./backend.js";
import * as docmod from "./doc.js";
import * as projects from "./projects.js";
import * as viewer from "./viewer.js";
import * as imagedoc from "./imagedoc.js";
import * as airedraw from "./airedraw.js";
import * as memory from "./memory.js";
import * as keys from "./keys.js";
import { ROLE_LIST } from "./team.js";
import { shippingRules } from "./shipping.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const num = (description) => ({ type: "number", description });
const vec3 = (description) => ({ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description });
const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

const POSITIONS = ["before", "after", "prepend", "append"];

function insertNodes(target, position, nodes) {
  if (position === "before") for (const n of nodes) target.parentNode.insertBefore(n, target);
  else if (position === "after") {
    let ref = target.nextSibling;
    for (const n of nodes) target.parentNode.insertBefore(n, ref);
  } else if (position === "prepend") {
    const first = target.firstChild;
    for (const n of nodes) target.insertBefore(n, first);
  } else for (const n of nodes) target.appendChild(n);
}

function assetTag(asset) {
  const src = asset.url;
  const alt = asset.name.replace(/"/g, "&quot;");
  if (asset.type === "image") return `<img src="${src}" alt="${alt}" style="max-width: 100%">`;
  if (asset.type === "video") return `<video src="${src}" controls style="max-width: 100%"></video>`;
  if (asset.type === "audio") return `<audio src="${src}" controls></audio>`;
  return `<a href="${src}">${alt}</a>`;
}


// The memory a command works on: a lead's own store, or the main PM's.
const mem = (ctx) => ctx.memory || memory.main();
const leadHub = (ctx) => {
  if (!ctx.hub) throw new Error("Project leads aren't running.");
  return ctx.hub;
};

function findProject(ws, key) {
  const list = ws.state.projects || [];
  const k = String(key || "").toLowerCase();
  const p = list.find((x) => x.id === key) || list.find((x) => x.name.toLowerCase() === k) || list.find((x) => x.name.toLowerCase().includes(k));
  if (!p) throw new Error(`No project "${key}" yet. Use project_import first${list.length ? `, or one of: ${list.map((x) => `${x.id} ${x.name}`).join(", ")}` : ""}.`);
  return p;
}
function fmtSize(n) {
  return n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n > 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
}

export const ACTIONS = [
  // ---- Memory: the cheat sheet in every prompt, notes and old chats ----
  {
    name: "memory_search",
    group: "memory",
    description: "Search your memory: the cheat sheet, the notes and every chat (this one and cleared ones) for a few words. Gives refs to read with memory_read. Use it before answering about earlier work, decisions or anything the person mentions from before.",
    input_schema: obj({ query: str("A few words to look for"), limit: num("Most results, default 8") }, ["query"]),
    run: (ctx, a) => {
      const hits = mem(ctx).search(a.query, a.limit || 8);
      if (!hits.length) return `Nothing in memory matches "${a.query}". Try other words.`;
      return hits.map((h) => `${h.ref} (${h.when || "?"}): ${h.snippet}`).join("\n");
    },
  },
  {
    name: "memory_read",
    group: "memory",
    description: "Read from memory by ref: a note's name (or note:name), sheet:m3 for a cheat-sheet line and its note, or chat:<name>#<n> for that part of an old chat (from memory_search).",
    input_schema: obj({ ref: str("Note name or a ref from memory_search") }, ["ref"]),
    run: (ctx, a) => mem(ctx).read(a.ref),
  },
  {
    name: "memory_write",
    group: "memory",
    description: "Save details in a memory note (markdown, one note per topic): decisions and why, facts, numbers, file names, what's left to do. append adds to the end; otherwise the note is replaced, so read it first. Point a cheat-sheet line at it with cheat_sheet_update note.",
    input_schema: obj({ note: str("Short name, like camera-rig"), title: str("Title for a new note"), content: str("Markdown"), append: { type: "boolean", description: "Add to the end instead of replacing" } }, ["note", "content"]),
    run: (ctx, a) => `Saved note ${mem(ctx).writeNote(a)}.`,
  },
  {
    name: "memory_delete_note",
    group: "memory",
    description: "Delete a memory note. Only when the person asks.",
    input_schema: obj({ note: str("Note name") }, ["note"]),
    run: (ctx, a) => `Deleted note ${mem(ctx).deleteNote(a.note)}.`,
  },
  {
    name: "cheat_sheet_update",
    group: "memory",
    description: "Add or change a line on the cheat sheet that's in your prompt every turn (matched by id, or by key). Keep it terse: key is 2-4 words, text under 120 characters, just enough to know the topic exists; details go in a note. kind: topic, decision, rule (a standing instruction in the person's own words) or todo. pin keeps a line when space runs out. remove takes a line off (rules and pinned lines only the person can remove).",
    input_schema: obj({ id: str("Line id like m3, to change it"), key: str("2-4 words"), text: str("Under 120 characters"), kind: str("Kind", { enum: ["topic", "decision", "rule", "todo"] }), note: str("Note name with the details"), pin: { type: "boolean", description: "Keep it when space runs out" }, remove: { type: "boolean", description: "Take the line off" } }),
    run: (ctx, a) => mem(ctx).updateLine(a, ctx.by),
  },
  // ---- Workspace ----
  {
    name: "get_state",
    group: "workspace",
    description: "Read the whole workspace as text: mode, cursor tool, selection, page outline, assets, flow and recent history steps.",
    input_schema: obj({}),
    run: ({ ws }) => ws.stateText(),
  },
  {
    name: "set_mode",
    group: "workspace",
    description: `Flip the top mode switch. One of: ${MODES.join(", ")}. Doc, web, image and 3d are built; app and cad show a placeholder.`,
    input_schema: obj({ mode: str("Mode to switch to", { enum: MODES }) }, ["mode"]),
    run: ({ ws }, { mode }) => {
      ws.setView((s) => {
        s.mode = mode;
        if (!TOOLS[mode].includes(s.tool)) s.tool = TOOLS[mode][0];
      });
      return `Mode is now ${mode}.`;
    },
  },
  {
    name: "set_tool",
    group: "workspace",
    description:
      "Switch the person's cursor tool. Web mode: select (click points at an element), interact (click works like a normal browser), text (click a text element to type in it). 3D mode: select, move, rotate, scale (the last three show a gizmo on the selected object).",
    input_schema: obj({ tool: str("Tool name for the current mode") }, ["tool"]),
    run: ({ ws }, { tool }) => {
      const allowed = TOOLS[ws.state.mode] || [];
      if (!allowed.includes(tool)) throw new Error(`Tool "${tool}" isn't in ${ws.state.mode} mode. Choose from: ${allowed.join(", ")}`);
      ws.setView((s) => (s.tool = tool));
      return `Cursor tool is now ${tool}.`;
    },
  },
  {
    name: "set_pm_model",
    group: "workspace",
    description: "Change which Claude model runs the PM, and its effort level. Takes effect on the next request.",
    input_schema: obj(
      {
        model: str("Model id", { enum: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "claude-fable-5-2"] }),
        effort: str("Effort level", { enum: ["low", "medium", "high", "xhigh", "max"] }),
      },
      [],
    ),
    run: ({ ws }, { model, effort }) => {
      ws.setView((s) => {
        if (model) s.pm.model = model;
        if (effort) s.pm.effort = effort;
      });
      return `PM is ${ws.state.pm.model}, effort ${ws.state.pm.effort}.`;
    },
  },
  {
    name: "undo",
    group: "history",
    description: "Undo the last change (any change, by the person or the PM).",
    input_schema: obj({}),
    run: ({ ws }) => {
      const step = ws.undo();
      return step ? `Undid step #${step.id}: ${step.label}` : "Nothing to undo.";
    },
  },
  {
    name: "redo",
    group: "history",
    description: "Redo the last undone change.",
    input_schema: obj({}),
    run: ({ ws }) => {
      const step = ws.redo();
      return step ? `Redid step #${step.id}: ${step.label}` : "Nothing to redo.";
    },
  },
  {
    name: "history_list",
    group: "history",
    description: "List the named history steps, newest last.",
    input_schema: obj({}),
    run: ({ ws }) => ws.history.map((h) => `#${h.id} ${h.label} (by ${h.by}, ${h.at})`).join("\n") || "No steps yet.",
  },

  // ---- Doc mode: one rich-text document, like a blank Word page ----
  {
    name: "doc_get",
    group: "doc",
    description:
      "Read the document: its title, word count and every top-level block with its id (d1, d2, ...), tag and text. Pass full: true for the whole HTML, or block_id for one block's HTML.",
    input_schema: obj({ full: { type: "boolean", description: "Return the whole HTML too" }, block_id: str("Return just this block's HTML") }),
    run: ({ ws }, { full, block_id } = {}) => {
      const d = ws.state.doc;
      if (block_id) return docmod.blockHtml(d, block_id);
      const st = docmod.stats(d);
      let out = `Title: ${d.title}\n${st.words} words, ${st.blocks} blocks\n\n${docmod.outline(d, 300)}`;
      if (full) out += `\n\nHTML:\n${docmod.stripIds(d.html)}`;
      return out;
    },
  },
  {
    name: "doc_set_title",
    group: "doc",
    description: "Rename the document (the name shown above the page and used for exports).",
    input_schema: obj({ title: str("New title") }, ["title"]),
    run: ({ ws, by }, { title }) => {
      ws.mutate(`Rename document to "${title}"`, by, (s) => (s.doc.title = String(title).slice(0, 200)));
      return `Document title is now "${ws.state.doc.title}".`;
    },
  },
  {
    name: "doc_replace_all",
    group: "doc",
    description:
      "Replace the whole document body with new HTML. Use p, h1-h4, ul/ol/li, blockquote, pre/code, hr, strong, em, u, s, a href, img src. Anything else (scripts, styles, classes) is stripped.",
    input_schema: obj({ html: str("The new document body HTML") }, ["html"]),
    run: ({ ws, by }, { html }) => {
      ws.mutate("Rewrite document", by, (s) => docmod.set(s.doc, html));
      return `Document rewritten.\n${docmod.outline(ws.state.doc, 120)}`;
    },
  },
  {
    name: "doc_insert",
    group: "doc",
    description:
      "Insert HTML blocks into the document. position: start, end (default), before or after (both need block_id). Example html: '<h2>Plan</h2><p>First, ...</p>'.",
    input_schema: obj(
      { html: str("HTML to insert"), position: str("Where", { enum: ["start", "end", "before", "after"] }), block_id: str("Block id for before/after") },
      ["html"],
    ),
    run: ({ ws, by }, { html, position = "end", block_id }) => {
      ws.mutate("Add to document", by, (s) =>
        docmod.edit(s.doc, (root, doc) => {
          const nodes = docmod.fragment(doc, html);
          if (position === "before" || position === "after") {
            if (!block_id) throw new Error("before/after needs block_id.");
            insertNodes(docmod.findBlock(root, block_id), position, nodes);
          } else {
            // A lone empty paragraph (the blank page) gets replaced, not kept.
            const only = root.children.length === 1 && !root.textContent.trim() && !root.querySelector("img") ? root.children[0] : null;
            insertNodes(root, position === "start" ? "prepend" : "append", nodes);
            if (only) only.remove();
          }
        }),
      );
      return `Inserted.\n${docmod.outline(ws.state.doc, 120)}`;
    },
  },
  {
    name: "doc_replace_block",
    group: "doc",
    description: "Replace one block (by id from doc_get) with new HTML, which can be one or more blocks.",
    input_schema: obj({ block_id: str("Block id"), html: str("Replacement HTML") }, ["block_id", "html"]),
    run: ({ ws, by }, { block_id, html }) => {
      ws.mutate(`Edit document block ${block_id}`, by, (s) =>
        docmod.edit(s.doc, (root, doc) => {
          const el = docmod.findBlock(root, block_id);
          const nodes = docmod.fragment(doc, html);
          insertNodes(el, "before", nodes);
          // Keep the id on the first new block so later calls can still find it.
          const firstEl = nodes.find((n) => n.nodeType === 1);
          if (firstEl) firstEl.setAttribute("data-bid", block_id);
          el.remove();
        }),
      );
      return `Replaced ${block_id}.\n${docmod.outline(ws.state.doc, 120)}`;
    },
  },
  {
    name: "doc_delete_block",
    group: "doc",
    description: "Delete one block from the document by its id.",
    input_schema: obj({ block_id: str("Block id") }, ["block_id"]),
    run: ({ ws, by }, { block_id }) => {
      ws.mutate(`Delete document block ${block_id}`, by, (s) => docmod.edit(s.doc, (root) => docmod.findBlock(root, block_id).remove()));
      return `Deleted ${block_id}.`;
    },
  },
  {
    name: "doc_find_replace",
    group: "doc",
    description: "Find and replace plain text across the document (inside text only, not tags). Returns how many were replaced.",
    input_schema: obj(
      { find: str("Text to find"), replace: str("Replacement text"), match_case: { type: "boolean", description: "Default false" } },
      ["find", "replace"],
    ),
    run: ({ ws, by }, { find, replace, match_case }) => {
      if (!find) throw new Error("find is empty.");
      const re = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), match_case ? "g" : "gi");
      let count = 0;
      ws.mutate(`Replace "${find}" in document`, by, (s) =>
        docmod.edit(s.doc, (root, doc) => {
          const walker = doc.createTreeWalker(root, 4);
          const texts = [];
          for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n);
          for (const t of texts) {
            const v = t.textContent.replace(re, () => (count++, replace));
            if (v !== t.textContent) t.textContent = v;
          }
        }),
      );
      return `Replaced ${count} match${count === 1 ? "" : "es"}.`;
    },
  },
  {
    name: "doc_insert_asset",
    group: "doc",
    description: "Put an image from the media pane into the document, at the end or before/after a block.",
    input_schema: obj(
      { asset_id: str("Image asset id"), position: str("Where", { enum: ["start", "end", "before", "after"] }), block_id: str("Block id for before/after") },
      ["asset_id"],
    ),
    run: (ctx, { asset_id, position, block_id }) => {
      const a = ctx.ws.state.assets.find((x) => x.id === asset_id);
      if (!a) throw new Error(`No asset ${asset_id}.`);
      if (a.type !== "image") throw new Error(`${a.name} is ${a.type}, and the document only takes images.`);
      const alt = a.name.replace(/"/g, "&quot;");
      return ACTIONS.find((x) => x.name === "doc_insert").run(ctx, { html: `<p><img src="${a.url}" alt="${alt}"></p>`, position, block_id });
    },
  },
  {
    name: "doc_save",
    group: "internal",
    description: "The editor's autosave: the person's typing, stored as one step per minute of editing.",
    input_schema: obj({ html: str("Body HTML"), title: str("Title") }),
    run: ({ ws, by }, { html, title }) => {
      ws.mutate(
        "Edit document",
        by,
        (s) => {
          if (typeof html === "string") docmod.set(s.doc, html);
          if (typeof title === "string") s.doc.title = title.slice(0, 200) || "Untitled document";
        },
        { coalesce: "doc-typing" },
      );
      return "saved";
    },
  },

  // ---- Private keys: names only; the values never come back ----
  {
    name: "plan_update",
    group: "plan",
    description: "Publish or update your visible plan (shown above the chat and on the person's task board). Call it first for any build or change request, with the whole plan in concrete steps, each pending. Call it again when a step starts (in_progress) or finishes (done), or is stuck (blocked); normally one step is in_progress at a time. Always send the FULL list, not a diff. waiting_for says what you need from the person (empty when nothing). clear: true removes the plan when the work is over.",
    input_schema: obj({
      title: str("What the plan is for, a few words"),
      steps: { type: "array", items: { type: "object", properties: { text: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "done", "blocked"] } }, required: ["text", "status"] }, description: "Every step, in order" },
      waiting_for: str("What you need from the person, or empty"),
      clear: { type: "boolean", description: "Remove the plan" },
    }),
    run: (ctx, a) => {
      if (!ctx.agent?.setPlan) throw new Error("No chat to put a plan on.");
      if (a.clear) return ctx.agent.setPlan(null), "Plan cleared.";
      const p = ctx.agent.setPlan({ title: a.title, steps: a.steps, waiting_for: a.waiting_for });
      if (!p) return "Plan cleared (it had no steps).";
      const done = p.steps.filter((s) => s.status === "done").length;
      return `Plan "${p.title || "untitled"}": ${done}/${p.steps.length} done${p.waiting_for ? `, waiting for: ${p.waiting_for}` : ""}.`;
    },
  },
  {
    name: "shipping_rules",
    group: "workspace",
    description: "How this install publishes things: where web apps go live (this computer, another server, or not set yet), the nginx steps that keep the live server safe, and what's needed for app stores. Read it before any deploy or publish.",
    input_schema: obj({}),
    run: () => shippingRules(),
  },
  {
    name: "usage_stats",
    group: "workspace",
    description: "Token use for your recent turns: input, output, and how much came from the prompt cache (hit_rate, in percent). Use it when the person asks about usage or caching.",
    input_schema: obj({ last: num("How many recent turns (default 50)") }),
    run: (ctx, a) => {
      if (!ctx.agent?.usageStats) throw new Error("No usage recorded here.");
      const u = ctx.agent.usageStats(Math.max(1, Math.min(Number(a.last) || 50, 1000)));
      if (!u.turns) return "No turns recorded yet.";
      return `Last ${u.turns} turns: ${u.hit_rate}% of input from the cache (read ${u.cache_read}, written ${u.cache_write}, uncached ${u.input}), output ${u.output}.\nRecent: ${u.recent.map((r) => `${r.at.slice(11, 16)} ${r.hit}%`).join(", ")}`;
    },
  },
  {
    name: "keys_list",
    group: "workspace",
    description: "List the private keys the person saved in the Keys panel (API keys and tokens): their names and notes, never the values. Commands get each as an environment variable by that name.",
    input_schema: obj({}),
    run: () => {
      const l = keys.list({ last4: false });
      return l.length
        ? l.map((k) => `${k.name}${k.note ? ` (${k.note})` : ""}${k.active ? "" : ": not in use, the env file sets this name"}`).join("\n") + "\n\nUse them by name in commands ($NAME). Don't print them."
        : "No private keys saved. The person adds them in the 🔑 Keys panel.";
    },
  },

  // ---- Project leads: one Claude per project, and the line between them and the main PM ----
  {
    name: "list_leads",
    group: "leads",
    description: "List the project leads (one per project brought into Studio): what each is doing, its model and the last thing it said.",
    input_schema: obj({}),
    run: (ctx) => leadHub(ctx).status(),
  },
  {
    name: "ask_lead",
    group: "leads",
    description:
      "Give a project's lead a task or a question. The lead works inside its own project, with its own memory, and its answer comes back to you here. wait: false sends it and goes on; the answer then comes as a report. Use this for project-specific work instead of doing it yourself.",
    input_schema: obj({ project: str("Project id or name"), message: str("What the lead should do or answer, with the context it needs"), wait: { type: "boolean", description: "Wait for the answer (default true)" } }, ["project", "message"]),
    run: (ctx, a) => leadHub(ctx).ask(a.project, a.message, { wait: a.wait !== false, from: ctx.by === "you" ? null : "pm" }),
  },
  {
    name: "get_lead_status",
    group: "leads",
    description: "One lead's status: busy or idle with busy_for_seconds (how long its current turn has really been running), queued messages, model, the last thing it said and the latest messages between you and it.",
    input_schema: obj({ project: str("Project id or name") }, ["project"]),
    run: (ctx, a) => leadHub(ctx).status(a.project),
  },
  {
    name: "set_lead_model",
    group: "leads",
    description: "Change which model (and effort) runs one project's lead, or every lead with project \"all\". Leave model empty to use the main PM's model again.",
    input_schema: obj(
      {
        project: str("Project id or name, or \"all\""),
        model: str("Model id, or empty for the main PM's", { enum: ["", "claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "claude-fable-5-2"] }),
        effort: str("Effort level", { enum: ["", "low", "medium", "high", "xhigh", "max"] }),
      },
      ["project"],
    ),
    run: (ctx, a) => {
      const hub = leadHub(ctx);
      const list = String(a.project).trim().toLowerCase() === "all" ? hub.all() : [hub.find(a.project)];
      if (!list.length) throw new Error("There are no leads yet.");
      const out = list.map((lead) => {
        const cfg = lead.setModel({ model: a.model, effort: a.effort });
        return `The ${lead.project.name} lead runs ${cfg.model}${cfg.own ? "" : " (the main PM's model)"}, effort ${cfg.effort}.`;
      });
      hub.changed();
      return out.join("\n");
    },
  },
  {
    name: "set_timer",
    group: "timers",
    description: "Set a timer for yourself: a follow-up check instead of waiting for the person to ask again (\"check back in 10 minutes\", \"revisit this tomorrow morning\"). Give exactly one of minutes (from now) or at (\"YYYY-MM-DD HH:MM\" in the person's local time; work it out from the current time in [Workspace right now], never guess). A day with no time (\"tomorrow\") means a sensible hour like 09:00, not midnight. When it fires you get a turn (not from the person) with the note; act on it like a message. project sends it to that project's lead instead. Timers survive a restart.",
    input_schema: obj({ note: str("What to check or do when it fires, with the context you'll need"), minutes: num("Minutes from now"), at: str("YYYY-MM-DD HH:MM in the person's time"), project: str("A project's lead gets it instead of you") }, ["note"]),
    run: (ctx, a) => {
      const hub = leadHub(ctx);
      const target = a.project ? hub.find(a.project).id : "pm";
      const t = hub.timers.add({ note: a.note, minutes: a.minutes, at: a.at, target });
      const v = hub.timers.view().find((x) => x.id === t.id);
      return `Timer ${t.id} set for ${v.when} (in ${v.in_minutes} min)${target !== "pm" ? `, for the ${hub.agent(target).project.name} lead` : ""}.`;
    },
  },
  {
    name: "list_timers",
    group: "timers",
    description: "The timers you've set and when each fires. Check it before answering \"what's coming up?\" or setting one that may already exist.",
    input_schema: obj({}),
    run: (ctx) => leadHub(ctx).timers.text(),
  },
  {
    name: "cancel_timer",
    group: "timers",
    description: "Cancel a timer by its id (from list_timers).",
    input_schema: obj({ id: str("Timer id like t1ab2") }, ["id"]),
    run: (ctx, a) => (leadHub(ctx).timers.remove(String(a.id)) ? `Cancelled ${a.id}.` : `No timer ${a.id}. ${leadHub(ctx).timers.text()}`),
  },
  {
    name: "read_lead_chat",
    group: "leads",
    description: "Read a lead's chat as it stands: what it was asked, what it said and the commands it ran, newest last. Doesn't interrupt it or start a turn. Use it to see what a lead is really doing instead of asking it.",
    input_schema: obj({ project: str("Project id or name"), max_chars: num("Most characters to return, newest kept (default 20000)") }, ["project"]),
    run: (ctx, a) => leadHub(ctx).readChat(a.project, Math.max(500, Math.min(Number(a.max_chars) || 20000, 100000))),
  },
  {
    name: "set_lead_team",
    group: "leads",
    description: `Give a project's lead an agent team of specialist roles (it becomes their Orchestrator), change the roles or their models, or turn it off. Only add roles the person asked for or the work clearly needs. Roles:\n${ROLE_LIST()}`,
    input_schema: obj({ project: str("Project id or name"), on: { type: "boolean", description: "Team on or off" }, roles: str('Exact role list, comma separated, or "all"'), add: str("Roles to add, comma separated"), remove: str("Roles to remove, comma separated"), models: { type: "object", description: "Model per role id, e.g. {\"reviewer\": \"claude-opus-5-5\"}; empty string = the lead's own model", additionalProperties: { type: "string" } } }, ["project"]),
    run: (ctx, a) => {
      const { project, ...change } = a;
      return leadHub(ctx).find(project).setTeam(change);
    },
  },
  {
    name: "keeper_projects",
    group: "keeper",
    description: "Git Keeper: every project in Studio with its folder, whether its lead is working right now, and when its chat last changed.",
    input_schema: obj({}),
    run: (ctx) => {
      const list = leadHub(ctx).all();
      if (!list.length) return "No projects in Studio yet.";
      return list
        .map((l) => {
          const at = l.display.at(-1)?.at;
          return `- ${l.project.id} "${l.project.name}": ${l.project.root || "(no folder known)"}${l.busy ? " (its lead is working right now: commit after it finishes)" : ""}${at ? `, last activity ${at.slice(0, 16).replace("T", " ")} UTC` : ""}`;
        })
        .join("\n");
    },
  },
  {
    name: "read_project_chat",
    group: "keeper",
    description: "Git Keeper: read a project lead's chat (what it was asked, what it said, the commands it ran), to write an honest commit message. Doesn't interrupt it.",
    input_schema: obj({ project: str("Project id or name"), max_chars: num("Most characters to return, newest kept (default 8000)") }, ["project"]),
    run: (ctx, a) => leadHub(ctx).readChat(a.project, Math.max(500, Math.min(Number(a.max_chars) || 8000, 50000))),
  },
  {
    name: "cancel_lead",
    group: "leads",
    description: "Stop a lead's current turn, for one that looks hung (busy_for_seconds far past what the job needs) or is going the wrong way. Its queued messages stay unless clear_queue. Tell the person you stopped it and why.",
    input_schema: obj({ project: str("Project id or name"), clear_queue: { type: "boolean", description: "Also drop its queued messages" } }, ["project"]),
    run: (ctx, a) => leadHub(ctx).cancel(a.project, { clearQueue: !!a.clear_queue }),
  },
  {
    name: "project_create",
    group: "leads",
    description: "Start a brand-new project: makes its folder, brings it into Studio (which gives it a lead) and, with initial_task, hands the lead its first job without waiting. Use it when the person wants something new that isn't part of an existing project.",
    input_schema: obj({ name: str("Short project name"), root: str("Folder to make (default: a new folder named after it in the work folder)"), initial_task: str("The lead's first job, with the context it needs") }, ["name"]),
    run: async (ctx, a) => {
      const name = String(a.name || "").trim().slice(0, 60);
      if (!name) throw new Error("Give the project a name.");
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
      const base = process.env.PM_FULL_ACCESS && /^(1|true|yes|on)$/i.test(process.env.PM_FULL_ACCESS) ? process.env.PM_WORKDIR || os.homedir() : path.join(path.dirname(ctx.assetDir), "projects");
      const root = path.resolve(a.root ? String(a.root) : path.join(base, slug));
      if ((ctx.ws.state.projects || []).some((p) => p.root === root)) throw new Error(`${root} is already a project in Studio. Use ask_lead with it.`);
      const existed = fs.existsSync(root);
      if (existed && fs.readdirSync(root).length) throw new Error(`${root} already has files in it. Bring it in with project_import instead.`);
      fs.mkdirSync(root, { recursive: true });
      const imported = await runAction(ctx, "project_import", { path: root, name, copy_media: false });
      const proj = (ctx.ws.state.projects || []).find((p) => p.root === root);
      let task = "";
      if (a.initial_task && proj) task = "\n" + (await leadHub(ctx).ask(proj.id, a.initial_task, { wait: false, from: ctx.by === "you" ? null : "pm" }));
      return `Made ${root}${existed ? " (it was there, empty)" : ""}. ${imported.split("\n")[0]}${task}`;
    },
  },
  {
    name: "team_set",
    group: "lead",
    description: `Turn your agent team on or off, or change its roles and their models. With a team you're the Orchestrator: you hand roles work with the Agent tool. Changes apply from your next turn. Roles:\n${ROLE_LIST()}`,
    input_schema: obj({ on: { type: "boolean", description: "Team on or off" }, roles: str('Exact role list, comma separated, or "all"'), add: str("Roles to add, comma separated"), remove: str("Roles to remove, comma separated"), models: { type: "object", description: "Model per role id, e.g. {\"reviewer\": \"claude-opus-5-5\"}; empty string = the lead's own model", additionalProperties: { type: "string" } } }),
    run: (ctx, a) => {
      if (!ctx.agent?.isLead) throw new Error("Only a project lead has a team.");
      return ctx.agent.setTeam(a);
    },
  },
  {
    name: "report_to_pm",
    group: "lead",
    description: "Send the main PM a message: a milestone, a blocker, a decision that touches other work, or a question for it. It reads it with the person's next message. Don't report every small step.",
    input_schema: obj({ message: str("What the main PM should know") }, ["message"]),
    run: (ctx, a) => {
      if (!ctx.agent?.isLead) throw new Error("Only a project lead reports to the main PM.");
      return leadHub(ctx).report(ctx.agent, a.message);
    },
  },

  // ---- Projects: bring in an existing project from this computer or git ----
  {
    name: "project_find",
    group: "projects",
    description:
      "Search this computer for a project folder by name (for example 'my-game'). Looks a few levels down under the home folders, /opt, /srv, /var/www, /mnt and /media, plus any extra folders you pass. Returns matching folder paths.",
    input_schema: obj({ name: str("Part of the folder name"), roots: { type: "array", items: { type: "string" }, description: "Extra folders to search first" } }, ["name"]),
    run: (ctx, { name, roots = [] }) => {
      const where = projects.searchRoots([...roots, process.env.PM_WORKDIR]);
      const hits = projects.find(name, where);
      return hits.length
        ? `Folders matching "${name}":\n${hits.join("\n")}\n\nImport one with project_import { path }.`
        : `No folder named like "${name}" under ${where.join(", ")}. Studio can only see folders its service user can read. Ask the person where it lives, or for its git address.`;
    },
  },
  {
    name: "project_import",
    group: "projects",
    description:
      "Bring a project into Studio from a folder on this computer (path) or a git repository (git_url, https or git@; private repos use the computer's git login). Copies its images, video, audio and 3D models into the media pane (one undoable step) and lists its docs, HTML pages and other files. Then use project_read_file, project_to_doc and project_to_page.",
    input_schema: obj(
      {
        path: str("Folder on this computer"),
        git_url: str("Git repository address"),
        name: str("Short name for the project"),
        copy_media: { type: "boolean", description: "Copy media into the media pane (default true)" },
      },
    ),
    run: async ({ ws, by, assetDir }, { path: dir, git_url, name, copy_media = true }) => {
      if (!dir && !git_url) throw new Error("Give a folder path or a git_url.");
      let root;
      let note = "";
      if (git_url) {
        const out = await projects.cloneRepo(git_url, path.join(path.dirname(assetDir), "projects"), name);
        root = out.dir;
        note = out.updated ? "Updated the earlier clone." : "Cloned.";
      } else root = projects.checkRoot(dir);
      const label = name || path.basename(root);
      const { files, truncated } = projects.walk(root);
      const s = ws.state;
      s.projects = s.projects || [];
      let proj = s.projects.find((p) => p.root === root);
      const media = { ...(proj?.media || {}) };
      let copied = { picked: [], skipped: 0, bytes: 0 };
      if (copy_media) {
        const fresh = files.filter((f) => !media[f.rel]);
        copied = projects.copyMedia(root, fresh, assetDir);
        if (copied.picked.length)
          ws.mutate(`Import ${copied.picked.length} files from ${label}`, by, (st) => {
            for (const c of copied.picked) {
              const id = "a" + (st.assets.length ? Math.max(...st.assets.map((a) => Number(a.id.slice(1)))) + 1 : 1);
              const url = `assets/${encodeURIComponent(c.file)}`;
              st.assets.push({ id, name: c.name, type: c.type, url, from: `${label}/${c.rel}` });
              media[c.rel] = url;
            }
          });
      }
      ws.setView((st) => {
        st.projects = st.projects || [];
        proj = st.projects.find((p) => p.root === root);
        if (!proj) {
          proj = { id: "p" + (st.projects.length ? Math.max(...st.projects.map((p) => Number(p.id.slice(1)))) + 1 : 1), root };
          st.projects.push(proj);
        }
        Object.assign(proj, { name: label, source: git_url ? "git" : "folder", url: git_url || undefined, importedAt: new Date().toISOString(), media, counts: projects.summary(files), files: files.length });
      });
      const by_kind = projects.summary(files);
      const list = (kind, n = 25) => files.filter((f) => f.kind === kind).slice(0, n).map((f) => `  ${f.rel}`).join("\n");
      const lines = [
        `${note ? note + " " : ""}Project ${proj.id} "${label}" at ${root}: ${files.length} files${truncated ? " (stopped counting at the limit)" : ""}.`,
        `By kind: ${Object.entries(by_kind).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`,
        copy_media ? `Copied ${copied.picked.length} media files into the media pane${copied.skipped ? `, skipped ${copied.skipped} (too many or too big; use project_import_media for specific ones)` : ""}.` : "Media not copied.",
      ];
      if (by_kind.doc) lines.push(`Docs:\n${list("doc")}`);
      if (by_kind.page) lines.push(`Pages:\n${list("page")}`);
      const top = files.filter((f) => f.kind === "file").slice(0, 40).map((f) => `  ${f.rel}`).join("\n");
      if (top) lines.push(`Other files (first 40; project_files lists them all):\n${top}`);
      lines.push("Next: project_read_file to read any of them, project_to_doc to put a doc in the document, project_to_page to load a page into Web mode.");
      return lines.join("\n");
    },
  },
  {
    name: "project_list",
    group: "projects",
    description: "List the projects brought into Studio, with where they live and what's in them.",
    input_schema: obj({}),
    run: ({ ws }) =>
      (ws.state.projects || []).map((p) => `${p.id} "${p.name}" ${p.source} ${p.root}${p.url ? ` (${p.url})` : ""}: ${p.files} files, ${Object.keys(p.media || {}).length} in the media pane`).join("\n") ||
      "No projects yet. Use project_find or project_import.",
  },
  {
    name: "project_files",
    group: "projects",
    description: "List a project's files (path, size, kind). Filter by part of the path or by kind: image, video, audio, model, doc, page, file.",
    input_schema: obj({ project: str("Project id or name"), filter: str("Part of the path"), kind: str("Kind"), limit: num("Most to list (default 300)") }, ["project"]),
    run: ({ ws }, { project, filter, kind, limit = 300 }) => {
      const p = findProject(ws, project);
      let { files } = projects.walk(p.root);
      if (filter) files = files.filter((f) => f.rel.toLowerCase().includes(filter.toLowerCase()));
      if (kind) files = files.filter((f) => f.kind === kind);
      const shown = files.slice(0, limit).map((f) => `${f.rel}  ${f.kind}  ${fmtSize(f.size)}${p.media?.[f.rel] ? "  (in media pane)" : ""}`);
      return `${files.length} files${files.length > shown.length ? `, first ${shown.length}` : ""}:\n${shown.join("\n")}`;
    },
  },
  {
    name: "project_read_file",
    group: "projects",
    description: "Read a text file from a project (code, docs, notes, config), up to 100 KB at a time. Hidden and secret files (.env, keys) are never read.",
    input_schema: obj({ project: str("Project id or name"), path: str("Path inside the project"), offset: num("Character to start from") }, ["project", "path"]),
    run: ({ ws }, { project, path: rel, offset = 0 }) => projects.readText(findProject(ws, project).root, rel, offset),
  },
  {
    name: "project_to_doc",
    group: "projects",
    description:
      "Put a project's Markdown, text or HTML file into the Doc mode document. mode replace (default when the document is blank) or append. Images it links to are pointed at the copies in the media pane.",
    input_schema: obj({ project: str("Project id or name"), path: str("File inside the project"), mode: str("replace or append", { enum: ["replace", "append"] }) }, ["project", "path"]),
    run: ({ ws, by }, { project, path: rel, mode }) => {
      const p = findProject(ws, project);
      const text = projects.readText(p.root, rel).replace(/\n\n\[\.\.\. \d+ more characters[^\]]*\]$/, "");
      const ext = path.extname(rel).toLowerCase();
      let html = ext === ".md" || ext === ".markdown" ? docmod.markdownToHtml(text) : ext === ".html" || ext === ".htm" ? (text.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? text) : docmod.textToHtml(text);
      html = projects.relink(html, rel, p.media || {});
      const how = mode || (docmod.isBlank(ws.state.doc) ? "replace" : "append");
      ws.mutate(`${how === "replace" ? "Load" : "Add"} ${path.basename(rel)} ${how === "replace" ? "into" : "to"} the document`, by, (s) => {
        if (how === "replace") {
          docmod.set(s.doc, html);
          if (/^untitled/i.test(s.doc.title)) s.doc.title = path.basename(rel).replace(/\.[^.]+$/, "");
        } else docmod.set(s.doc, s.doc.html + html);
      });
      ws.setView((s) => {
        s.mode = "doc";
        s.tool = "text";
      });
      const st = docmod.stats(ws.state.doc);
      return `${how === "replace" ? "Loaded" : "Appended"} ${rel}: the document now has ${st.words} words in ${st.blocks} blocks. Switched to Doc mode.`;
    },
  },
  {
    name: "project_to_page",
    group: "projects",
    description: "Load one of a project's HTML pages into Web mode, replacing the current page (undoable). Local stylesheets are inlined and local images point at the media pane copies.",
    input_schema: obj({ project: str("Project id or name"), path: str("HTML file inside the project") }, ["project", "path"]),
    run: ({ ws, by }, { project, path: rel }) => {
      const p = findProject(ws, project);
      let html = projects.readText(p.root, rel).replace(/\n\n\[\.\.\. \d+ more characters[^\]]*\]$/, "");
      html = projects.relink(projects.inlineCss(html, p.root, rel), rel, p.media || {});
      ws.mutate(`Load ${rel} from ${p.name}`, by, (s) => {
        const doc = web.load(/<html[\s>]/i.test(html) ? html : `<!DOCTYPE html><html><head></head><body>${html}</body></html>`);
        web.tagAll(doc, s.web);
        s.web.html = web.serialize(doc);
      });
      ws.setView((s) => {
        s.mode = "web";
        if (!TOOLS.web.includes(s.tool)) s.tool = "select";
      });
      return `Loaded ${rel} into Web mode. Scripts on the page don't run in the preview's select mode; switch to interact to try it.`;
    },
  },
  {
    name: "project_import_media",
    group: "projects",
    description: "Copy specific media files (or whole folders) from a project into the media pane, for ones the first import skipped.",
    input_schema: obj({ project: str("Project id or name"), paths: { type: "array", items: { type: "string" }, description: "Files or folders inside the project" } }, ["project", "paths"]),
    run: ({ ws, by, assetDir }, { project, paths }) => {
      const p = findProject(ws, project);
      for (const r of paths) projects.resolveInside(p.root, r);
      const { files } = projects.walk(p.root);
      const media = { ...(p.media || {}) };
      const copied = projects.copyMedia(p.root, files.filter((f) => !media[f.rel]), assetDir, { only: paths.map((x) => x.replace(/^\/+/, "")) });
      if (!copied.picked.length) return "Nothing new to copy there (only images, video, audio and 3D models are copied).";
      ws.mutate(`Import ${copied.picked.length} files from ${p.name}`, by, (st) => {
        for (const c of copied.picked) {
          const id = "a" + (st.assets.length ? Math.max(...st.assets.map((a) => Number(a.id.slice(1)))) + 1 : 1);
          const url = `assets/${encodeURIComponent(c.file)}`;
          st.assets.push({ id, name: c.name, type: c.type, url, from: `${p.name}/${c.rel}` });
          media[c.rel] = url;
        }
      });
      ws.setView((st) => (st.projects.find((x) => x.id === p.id).media = media));
      return `Copied ${copied.picked.length} files into the media pane${copied.skipped ? `, skipped ${copied.skipped}` : ""}.`;
    },
  },

  // ---- Web mode: reading ----
  {
    name: "web_get_outline",
    group: "web",
    description: "Read the page structure as an indented outline. Each line is [id] <tag#id.class> \"text\". Use the [id] values with the other web_ commands.",
    input_schema: obj({ root_id: str("Optional element id to outline only that subtree"), max_depth: num("How deep to go (default 8)") }),
    run: ({ ws }, { root_id, max_depth }) => {
      const doc = ws.page();
      if (!root_id) return web.outline(doc, max_depth || 8);
      const el = web.mustGet(doc, root_id);
      const fakeDoc = { body: el };
      return web.outline(fakeDoc, max_depth || 8);
    },
  },
  {
    name: "web_get_element",
    group: "web",
    description: "Read one element: tag, attributes, text, its path from <body>, and its HTML.",
    input_schema: obj({ id: str("Element id, like e12") }, ["id"]),
    run: ({ ws }, { id }) => JSON.stringify(web.elementInfo(web.mustGet(ws.page(), id)), null, 2),
  },
  {
    name: "web_find",
    group: "web",
    description: "Find elements by a CSS selector, or by text they contain. Returns matching ids.",
    input_schema: obj({ selector: str("CSS selector, like 'h1' or '.card'"), text: str("Text to look for (case-insensitive)") }),
    run: ({ ws }, { selector, text }) => {
      const doc = ws.page();
      let els = selector ? [...doc.body.querySelectorAll(selector)] : [...doc.body.querySelectorAll("*")];
      if (text) {
        const t = text.toLowerCase();
        els = els.filter((el) => (el.textContent || "").toLowerCase().includes(t));
        // keep the deepest matches only
        els = els.filter((el) => !els.some((o) => o !== el && el.contains(o)));
      }
      return els.slice(0, 50).map(web.describe).join("\n") || "No matches.";
    },
  },
  {
    name: "web_get_page_css",
    group: "web",
    description: "Read the page's main stylesheet (the <style id=\"anvil-page-css\"> block).",
    input_schema: obj({}),
    run: ({ ws }) => web.ensurePageCss(ws.page()).textContent || "(empty)",
  },
  {
    name: "web_export_html",
    group: "web",
    description: "Read the full page HTML as it would be exported (without Anvil's ids).",
    input_schema: obj({}),
    run: ({ ws }) => web.stripIds(ws.state.web.html),
  },

  // ---- Web mode: editing (each is one undoable step) ----
  {
    name: "web_select",
    group: "web",
    description: "Select an element, the same as the person clicking it with the select tool. Pass an empty id to clear.",
    input_schema: obj({ id: str("Element id, or empty to clear") }, ["id"]),
    run: ({ ws }, { id }) => {
      if (!id) {
        ws.setView((s) => (s.selected = null));
        return "Selection cleared.";
      }
      const el = web.mustGet(ws.page(), id);
      ws.setView((s) => (s.selected = el.getAttribute(web.ID_ATTR)));
      return `Selected ${web.describe(el)}`;
    },
  },
  {
    name: "web_set_text",
    group: "web",
    description: "Replace an element's text. Only for elements with no child elements (use web_replace_element otherwise).",
    input_schema: obj({ id: str("Element id"), text: str("New text") }, ["id", "text"]),
    run: ({ ws, by }, { id, text }) =>
      ws.editPage(`Set text of ${id}`, by, (doc) => {
        const el = web.mustGet(doc, id);
        if (el.children.length) throw new Error(`${id} has child elements; use web_replace_element so they aren't lost.`);
        el.textContent = text;
        return `Text of ${web.describe(el)} set.`;
      }),
  },
  {
    name: "web_set_style",
    group: "web",
    description: "Set inline CSS properties on one element, merged with what's there. Pass an empty string as a value to remove that property.",
    input_schema: obj(
      { id: str("Element id"), styles: { type: "object", description: "CSS property to value, like {\"color\": \"#c00\", \"padding\": \"12px\"}", additionalProperties: { type: "string" } } },
      ["id", "styles"],
    ),
    run: ({ ws, by }, { id, styles }) =>
      ws.editPage(`Style ${id}: ${Object.keys(styles).join(", ")}`, by, (doc) => {
        const el = web.mustGet(doc, id);
        const map = web.parseStyle(el.getAttribute("style"));
        for (const [k, v] of Object.entries(styles)) map[k.trim().toLowerCase()] = v;
        const out = web.styleToString(map);
        if (out) el.setAttribute("style", out);
        else el.removeAttribute("style");
        return `Style on ${id} is now: ${out || "(none)"}`;
      }),
  },
  {
    name: "web_set_attribute",
    group: "web",
    description: "Set an attribute (like href, src, class, alt) on an element. Pass remove: true to delete it.",
    input_schema: obj({ id: str("Element id"), name: str("Attribute name"), value: str("New value"), remove: { type: "boolean", description: "Delete the attribute" } }, ["id", "name"]),
    run: ({ ws, by }, { id, name, value, remove }) => {
      if (name === web.ID_ATTR) throw new Error("That attribute is managed by Anvil.");
      if (/^on/i.test(name)) throw new Error("Inline event handlers aren't allowed; add a <script> with web_insert_html instead.");
      return ws.editPage(`${remove ? "Remove" : "Set"} ${name} on ${id}`, by, (doc) => {
        const el = web.mustGet(doc, id);
        if (remove) el.removeAttribute(name);
        else el.setAttribute(name, value ?? "");
        return `${web.describe(el)} updated.`;
      });
    },
  },
  {
    name: "web_replace_element",
    group: "web",
    description: "Replace an element (and everything inside it) with new HTML.",
    input_schema: obj({ id: str("Element id"), html: str("Replacement HTML") }, ["id", "html"]),
    run: ({ ws, by }, { id, html }) =>
      ws.editPage(`Replace ${id}`, by, (doc) => {
        const el = web.mustGet(doc, id);
        if (el === doc.body) throw new Error("Use web_replace_page to replace the whole body.");
        const nodes = web.fragment(doc, html);
        insertNodes(el, "before", nodes);
        el.remove();
        return `Replaced ${id}. New ids are assigned; read the outline again before editing inside it.`;
      }),
  },
  {
    name: "web_insert_html",
    group: "web",
    description: "Insert new HTML before, after, or inside (prepend/append) an element.",
    input_schema: obj({ target_id: str("Element id"), position: str("Where to insert", { enum: POSITIONS }), html: str("HTML to insert") }, ["target_id", "position", "html"]),
    run: ({ ws, by }, { target_id, position, html }) =>
      ws.editPage(`Insert ${position} ${target_id}`, by, (doc) => {
        const el = web.mustGet(doc, target_id);
        if (el === doc.body && (position === "before" || position === "after")) throw new Error("Use prepend or append on <body>.");
        insertNodes(el, position, web.fragment(doc, html));
        return `Inserted ${position} ${target_id}.`;
      }),
  },
  {
    name: "web_remove_element",
    group: "web",
    description: "Delete an element and everything inside it.",
    input_schema: obj({ id: str("Element id") }, ["id"]),
    run: ({ ws, by }, { id }) =>
      ws.editPage(`Remove ${id}`, by, (doc) => {
        const el = web.mustGet(doc, id);
        if (el === doc.body) throw new Error("Can't remove <body>.");
        const d = web.describe(el);
        el.remove();
        return `Removed ${d}.`;
      }),
  },
  {
    name: "web_set_page_css",
    group: "web",
    description: "Replace the page's main stylesheet (the <style id=\"anvil-page-css\"> block). Read it first with web_get_page_css.",
    input_schema: obj({ css: str("Full stylesheet") }, ["css"]),
    run: ({ ws, by }, { css }) =>
      ws.editPage("Edit page stylesheet", by, (doc) => {
        web.ensurePageCss(doc).textContent = css;
        return "Stylesheet updated.";
      }),
  },
  {
    name: "web_set_title",
    group: "web",
    description: "Set the page's <title>.",
    input_schema: obj({ title: str("Page title") }, ["title"]),
    run: ({ ws, by }, { title }) =>
      ws.editPage("Set page title", by, (doc) => {
        let t = doc.querySelector("title");
        if (!t) {
          t = doc.createElement("title");
          doc.head.appendChild(t);
        }
        t.textContent = title;
        return `Title is now "${title}".`;
      }),
  },
  {
    name: "web_replace_page",
    group: "web",
    description: "Replace the whole page with a new HTML document. Use for a fresh start or a big redesign; prefer smaller edits otherwise.",
    input_schema: obj({ html: str("Full HTML document") }, ["html"]),
    run: ({ ws, by }, { html }) =>
      ws.mutate("Replace whole page", by, (s) => {
        const doc = web.load(/<html[\s>]/i.test(html) ? html : `<!DOCTYPE html><html><head></head><body>${html}</body></html>`);
        web.tagAll(doc, s.web);
        s.web.html = web.serialize(doc);
        return "Page replaced.";
      }),
  },

  // ---- 3D mode (three.js in the browser; Blender on the backend machine for heavy work) ----
  {
    name: "scene_get",
    group: "3d",
    description: "Read the 3D scene as data: every object's id, kind, position, rotation (degrees), scale, color and world bounds in meters. y is up.",
    input_schema: obj({}),
    run: ({ ws }) => scene.sceneText(ws.state.scene, ws.state.measured, ws.state.selected3d),
  },
  {
    name: "scene_add",
    group: "3d",
    description: `Add a gray-box shape. Kinds: ${scene.KINDS.filter((k) => k !== "model").join(", ")}. At scale 1 each is about 1 m across (plane is flat, capsule is 0.6 x 1.6 m). Without a position it sits on the ground at the origin.`,
    input_schema: obj(
      {
        kind: str("Shape", { enum: scene.KINDS.filter((k) => k !== "model") }),
        name: str("Name, like 'north wall'"),
        position: vec3("[x, y, z] center in meters"),
        rotation: vec3("[x, y, z] in degrees"),
        scale: vec3("[x, y, z] size multipliers, like [4, 3, 0.2] for a wall"),
        color: str("Hex color like #8a8f99"),
      },
      ["kind"],
    ),
    run: ({ ws, by }, input) =>
      ws.mutate(`Add ${input.kind}${input.name ? ` "${input.name}"` : ""}`, by, (s) => {
        const o = scene.makeObject(s.scene, input);
        s.scene.objects.push(o);
        return `Added ${scene.describeObject(o, s.measured)}`;
      }),
  },
  {
    name: "scene_add_model",
    group: "3d",
    description: "Put a 3D model from the media pane (a .glb or .gltf asset) into the scene. Convert other formats first with blender_convert.",
    input_schema: obj({ asset_id: str("Asset id"), name: str("Name"), position: vec3("[x, y, z]"), rotation: vec3("degrees"), scale: vec3("multipliers") }, ["asset_id"]),
    run: ({ ws, by }, input) => {
      const a = ws.state.assets.find((x) => x.id === input.asset_id);
      if (!a) throw new Error(`No asset ${input.asset_id}.`);
      if (!/\.(glb|gltf)(\?|$)/i.test(a.url)) throw new Error(`${a.name} isn't a .glb or .gltf. Run blender_convert on it first.`);
      return ws.mutate(`Add model "${input.name || a.name}"`, by, (s) => {
        const o = scene.makeObject(s.scene, { ...input, kind: "model", name: input.name || a.name });
        s.scene.objects.push(o);
        return `Added ${o.id}. Its size shows in scene_get once the viewport has loaded it.`;
      });
    },
  },
  {
    name: "scene_update",
    group: "3d",
    description: "Move, rotate, scale, rename or recolor one object. Only the fields you pass change.",
    input_schema: obj({ id: str("Object id, like o3"), name: str("Name"), position: vec3("[x, y, z]"), rotation: vec3("degrees"), scale: vec3("multipliers"), color: str("Hex color") }, ["id"]),
    run: ({ ws, by }, { id, ...changes }) => {
      const keys = Object.keys(changes).filter((k) => changes[k] !== undefined);
      return ws.mutate(`${keys.length === 1 && keys[0] === "position" ? "Move" : "Edit"} ${id} (${keys.join(", ")})`, by, (s) => {
        const o = s.scene.objects.find((x) => x.id === id);
        if (!o) throw new Error(`No object ${id}. Call scene_get for ids.`);
        for (const k of keys) o[k] = changes[k];
        return `Now ${scene.describeObject(o, s.measured)}`;
      });
    },
  },
  {
    name: "scene_duplicate",
    group: "3d",
    description: "Copy an object, shifted by an offset (default 1.5 m along x).",
    input_schema: obj({ id: str("Object id"), offset: vec3("[x, y, z] shift in meters") }, ["id"]),
    run: ({ ws, by }, { id, offset = [1.5, 0, 0] }) =>
      ws.mutate(`Duplicate ${id}`, by, (s) => {
        const o = s.scene.objects.find((x) => x.id === id);
        if (!o) throw new Error(`No object ${id}.`);
        const copy = { ...structuredClone(o), id: "o" + s.scene.nextId++, name: `${o.name} copy`, position: o.position.map((v, i) => v + offset[i]) };
        s.scene.objects.push(copy);
        if (s.measured[o.id]) s.measured[copy.id] = s.measured[o.id];
        return `Added ${copy.id}.`;
      }),
  },
  {
    name: "scene_remove",
    group: "3d",
    description: "Delete an object from the scene.",
    input_schema: obj({ id: str("Object id") }, ["id"]),
    run: ({ ws, by }, { id }) =>
      ws.mutate(`Remove ${id}`, by, (s) => {
        const i = s.scene.objects.findIndex((x) => x.id === id);
        if (i < 0) throw new Error(`No object ${id}.`);
        s.scene.objects.splice(i, 1);
        if (s.selected3d === id) s.selected3d = null;
        return `Removed ${id}.`;
      }),
  },
  {
    name: "scene_select",
    group: "3d",
    description: "Select an object, the same as the person clicking it. Pass an empty id to clear.",
    input_schema: obj({ id: str("Object id, or empty") }, ["id"]),
    run: ({ ws }, { id }) => {
      if (id && !ws.state.scene.objects.some((o) => o.id === id)) throw new Error(`No object ${id}.`);
      ws.setView((s) => (s.selected3d = id || null));
      return id ? `Selected ${id}.` : "Selection cleared.";
    },
  },
  {
    name: "scene_set_background",
    group: "3d",
    description: "Set the viewport's background color.",
    input_schema: obj({ color: str("Hex color") }, ["color"]),
    run: ({ ws, by }, { color }) => ws.mutate("Set background", by, (s) => ((s.scene.background = color), `Background is ${color}.`)),
  },
  {
    name: "scene_report_bounds",
    group: "internal",
    description: "Used by the viewport to report a loaded model's measured size. The PM doesn't need this.",
    input_schema: obj({ id: str("Object id"), size: vec3("Size at scale 1"), center: vec3("Center offset at scale 1"), v: num("How it was measured") }, ["id", "size", "center"]),
    run: ({ ws }, { id, size, center, v }) => {
      ws.setView((s) => (s.measured[id] = { size, center, ...(v ? { v } : {}) }));
      return "ok";
    },
  },

  {
    name: "viewport_look",
    group: "3d",
    description:
      "See the 3D viewport: renders the scene in the person's open Studio tab and returns pictures you can look at, plus where each object lands in the picture. " +
      "Work coarse to fine: first a small whole-scene view (size 384-512), then close-ups of the part you're working on (target an object id, bigger size). " +
      "views: current (the person's own camera), front (+z looking toward -z), back, left, right, top, three_quarter. Pass several to see an object from all sides in one call. " +
      "Use it after edits that change how things look, to check your work.",
    input_schema: obj({
      target: str("Object id to frame, like o4. Leave out to frame the whole scene (or keep the person's view with 'current')."),
      views: { type: "array", items: { type: "string", enum: ["current", "front", "back", "left", "right", "top", "three_quarter"] }, description: "Angles, default ['current']" },
      size: num("Picture width and height in pixels, 256-1024 (default 512)"),
      padding: num("Extra room around the target, 1 = tight, default 1.25"),
      show_selection: { type: "boolean", description: "Draw the orange selection box (default false)" },
    }),
    run: async ({ ws }, { target, views, size = 512, padding = 1.25, show_selection = false } = {}) => {
      if (target && !ws.state.scene.objects.some((o) => o.id === target)) throw new Error(`No object ${target} in the scene. Call scene_get for ids.`);
      const v = (views && views.length ? views : ["current"]).slice(0, 6);
      const px = Math.max(256, Math.min(1024, Math.round(size)));
      const shot = await viewer.capture({ kind: "3d", target: target || null, views: v, size: px, padding: Math.max(1, Math.min(4, padding)), showSelection: !!show_selection });
      if (!shot.images.length) throw new Error("The viewport answered with no picture.");
      return { text: `Viewport, ${shot.images.length} view${shot.images.length === 1 ? "" : "s"} at ${px}x${px}: ${shot.images.map((i) => i.label).join(", ")}.\n${shot.info}`, images: shot.images };
    },
  },

  // ---- Backend on the backend machine ----
  {
    name: "backend_status",
    group: "backend",
    description: "Check the backend on the backend machine: whether it's reachable, which Blender it has, its GPUs, and whether scripts are allowed.",
    input_schema: obj({}),
    run: async () => JSON.stringify(await backend.status(), null, 2),
  },
  {
    name: "blender_convert",
    group: "backend",
    description: "Convert a model asset (FBX, OBJ, STL, PLY, DAE, ABC, USD, glTF) to .glb with Blender on the backend machine. The .glb is added to the media pane as a new asset.",
    input_schema: obj({ asset_id: str("Asset id") }, ["asset_id"]),
    run: async ({ ws, by, assetDir }, { asset_id }) => {
      const a = ws.state.assets.find((x) => x.id === asset_id);
      if (!a) throw new Error(`No asset ${asset_id}.`);
      const out = await backend.convert(a.name, await backend.assetBytes(a, assetDir));
      return saveGlb(ws, by, assetDir, out.data, a.name.replace(/\.[^.]+$/, "") + ".glb", `Convert ${a.name} to glb`) + (out.log ? `\nBlender log tail:\n${out.log}` : "");
    },
  },
  {
    name: "blender_run_script",
    group: "backend",
    description:
      "Run a Blender Python (bpy) script headless on the backend machine. If asset_id is given, that model is imported first. After the script, the whole Blender scene is exported to .glb and added to the media pane. Print what you want to read back; stdout returns. Only works when the backend allows scripts.",
    input_schema: obj({ script: str("Blender Python code"), asset_id: str("Optional model asset to import first"), output_name: str("Name for the result, like 'chair-rounded.glb'") }, ["script"]),
    run: async ({ ws, by, assetDir }, { script, asset_id, output_name }) => {
      let input = null;
      if (asset_id) {
        const a = ws.state.assets.find((x) => x.id === asset_id);
        if (!a) throw new Error(`No asset ${asset_id}.`);
        input = { name: a.name, bytes: await backend.assetBytes(a, assetDir) };
      }
      const out = await backend.runScript(script, input);
      let msg = `Script finished.\nstdout:\n${out.stdout || "(nothing)"}`;
      if (out.data) msg += "\n" + saveGlb(ws, by, assetDir, out.data, output_name || "blender-result.glb", `Blender script result`);
      return msg;
    },
  },

  // ---- Image mode: a layered picture editor ----
  {
    name: "image_get",
    group: "image",
    description: "Read the open image as data: size, layers (bottom to top) with their ids, opacity, blend and visibility, the active layer and the selection. Call it before editing, and image_look to see the pixels.",
    input_schema: obj({}),
    run: ({ ws }) => imagedoc.summary(ws.state.image),
  },
  {
    name: "image_look",
    group: "image",
    description: "See the image: renders it (or one layer, or a region) and gives you the picture. Look before you judge or redraw something, and again after edits to check them. Zoom in on a region for detail.",
    input_schema: obj({
      layer: str("Only this layer, like L2 (default: everything visible)"),
      region: obj({ x: num("Left, px"), y: num("Top, px"), w: num("Width, px"), h: num("Height, px") }, ["x", "y", "w", "h"]),
      size: num("Longest side of the picture you get, 256 to 1024 (default 768)"),
      grid: { type: "boolean", description: "Draw a labeled 100 px grid over it, to read coordinates (default false)" },
    }),
    run: async (ctx, args) => {
      needImage(ctx.ws);
      const r = await imagedoc.ask("look", { ...args, doc: ctx.ws.state.image });
      const images = (r.images || []).slice(0, 4).map((im) => {
        const { mime, buf } = imagedoc.decodeImage(im.data);
        const data = buf.toString("base64");
        return { label: im.label || "image", data, mime, file: viewer.saveLook(data, mime) };
      });
      if (!images.length) throw new Error("The tab sent no picture.");
      return { text: `${r.info || "The image."}`, images };
    },
  },
  {
    name: "image_new",
    group: "image",
    description: "Start a new blank image and switch to Image mode.",
    input_schema: obj({ width: num("Pixels, up to 8192"), height: num("Pixels, up to 8192"), background: str("A color like #ffffff, or transparent (default white)"), title: str("Name") }, ["width", "height"]),
    run: (ctx, args) => imageEdit(ctx, `New image ${Math.round(args.width)}×${Math.round(args.height)}`, "new", args, { mode: true }),
  },
  {
    name: "image_open",
    group: "image",
    description: "Open a picture in Image mode for editing: a media pane asset id, a file on this computer, a viewport picture (api/look/...) or an http(s) address. as_layer adds it as a new layer of the open image instead.",
    input_schema: obj({ source: str("Asset id, file path, api/look/... or http(s) address"), as_layer: { type: "boolean", description: "Add as a new layer of the open image (default false: open as a new image)" }, x: num("Left, when added as a layer"), y: num("Top, when added as a layer") }, ["source"]),
    run: async (ctx, { source, as_layer = false, x, y }) => {
      const m = chatMedia(ctx.ws, ctx.assetDir, { source, type: "image" });
      if (as_layer) needImage(ctx.ws);
      if (/^https?:\/\//i.test(m.url)) m.url = await downloadImage(m.url, ctx.assetDir);
      return imageEdit(ctx, as_layer ? `Add ${m.name} as a layer` : `Open ${m.name} in Image mode`, as_layer ? "place" : "open", { url: m.url, name: m.name, x, y }, { mode: true });
    },
  },
  {
    name: "image_layer",
    group: "image",
    description:
      "Work with layers. add makes a new layer (empty, or filled with fill_color) above the active one and makes it active; duplicate, delete, merge_down and flatten do what they say; update changes name, opacity (0-1), blend, visible, locked or position (x, y); move puts a layer at to_index (0 = bottom) or one step up/down; select makes it the active layer.",
    input_schema: obj(
      {
        action: str("What to do", { enum: ["add", "duplicate", "delete", "merge_down", "flatten", "update", "move", "select"] }),
        layer: str("Layer id like L2 (default: the active layer)"),
        name: str("Layer name"),
        opacity: num("0 to 1"),
        blend: str("Blend mode", { enum: imagedoc.BLENDS }),
        visible: { type: "boolean", description: "Show or hide" },
        locked: { type: "boolean", description: "Lock against edits" },
        x: num("Left, px"),
        y: num("Top, px"),
        to_index: num("New place in the stack, 0 = bottom"),
        direction: str("up or down", { enum: ["up", "down"] }),
        fill_color: str("For add: fill the new layer with this color"),
      },
      ["action"],
    ),
    run: (ctx, args) => {
      const img = needImage(ctx.ws);
      const id = args.layer || img.active;
      const L = img.layers.find((l) => l.id === id);
      if (args.action !== "add" && args.action !== "flatten" && !L) throw new Error(`No layer ${id}. Call image_get for ids.`);
      const label = { add: `Add layer ${args.name || ""}`.trim(), duplicate: `Duplicate ${L?.name}`, delete: `Delete layer ${L?.name}`, merge_down: `Merge ${L?.name} down`, flatten: "Flatten image", update: `Change layer ${L?.name}`, move: `Move layer ${L?.name}`, select: `Select layer ${L?.name}` }[args.action];
      // Structure-only changes need no pixels, so they work without an open tab.
      if (["update", "move", "select", "delete", "duplicate"].includes(args.action) || (args.action === "add" && !args.fill_color)) {
        return ctx.ws.mutate(label, ctx.by, (s) => {
          const im = structuredClone(s.image);
          const i = im.layers.findIndex((l) => l.id === id);
          if (args.action === "update") {
            const l = im.layers[i];
            for (const k of ["name", "opacity", "blend", "visible", "locked", "x", "y"]) if (args[k] !== undefined) l[k] = args[k];
          } else if (args.action === "move") {
            const [l] = im.layers.splice(i, 1);
            const to = args.to_index !== undefined ? args.to_index : i + (args.direction === "down" ? -1 : 1);
            im.layers.splice(Math.max(0, Math.min(im.layers.length, Math.round(to))), 0, l);
          } else if (args.action === "select") im.active = id;
          else if (args.action === "delete") {
            if (im.layers.length === 1) throw new Error("That's the last layer. Make a new image instead, or clear it.");
            im.layers.splice(i, 1);
            if (im.active === id) im.active = im.layers[Math.max(0, i - 1)].id;
          } else if (args.action === "duplicate") {
            const nid = `L${im.nextId++}`;
            im.layers.splice(i + 1, 0, { ...im.layers[i], id: nid, name: args.name || `${im.layers[i].name} copy` });
            im.active = nid;
          } else {
            const nid = `L${im.nextId++}`;
            const at = Math.max(0, im.layers.findIndex((l) => l.id === im.active)) + 1;
            im.layers.splice(at, 0, { id: nid, name: args.name || `Layer ${im.nextId - 1}`, file: null, x: 0, y: 0, w: 0, h: 0, opacity: args.opacity ?? 1, blend: args.blend || "normal", visible: true, locked: false });
            im.active = nid;
          }
          s.image = imagedoc.resolveDoc(im);
          return args.action === "add" || args.action === "duplicate" ? `Done. The new layer is ${s.image.active}.` : "Done.";
        }, args.action === "select" ? { coalesce: "image-active-layer" } : {});
      }
      return imageEdit(ctx, label, "layer", args);
    },
  },
  {
    name: "image_select",
    group: "image",
    description:
      "Set the selection, which limits fills, drawing, adjustments, filters and clears to that area. rect, ellipse and lasso (points) take image pixels; wand picks similar color around x,y (tolerance 0-255); layer_alpha selects a layer's opaque pixels; all, none and invert too. mode add, subtract or intersect combines with the current selection.",
    input_schema: obj(
      {
        kind: str("Kind", { enum: ["rect", "ellipse", "lasso", "wand", "layer_alpha", "all", "none", "invert"] }),
        x: num("Left (or the wand's point)"),
        y: num("Top (or the wand's point)"),
        w: num("Width"),
        h: num("Height"),
        points: { type: "array", items: { type: "array", items: { type: "number" } }, description: "Lasso: [[x,y], ...]" },
        tolerance: num("Wand: 0-255, default 32"),
        sample: str("Wand: sample the active layer or everything visible (default)", { enum: ["layer", "all"] }),
        layer: str("For layer_alpha"),
        mode: str("How to combine with the current selection (default replace)", { enum: ["replace", "add", "subtract", "intersect"] }),
      },
      ["kind"],
    ),
    run: (ctx, args) => {
      const img = needImage(ctx.ws);
      const mode = args.mode || "replace";
      const simple = mode === "replace" && ["rect", "ellipse", "lasso", "all", "none"].includes(args.kind);
      if (simple || (args.kind === "invert" && img.selection && img.selection.kind !== "mask")) {
        return ctx.ws.mutate(`Select ${args.kind}`, ctx.by, (s) => {
          const im = structuredClone(s.image);
          if (args.kind === "none") im.selection = null;
          else if (args.kind === "all") im.selection = { kind: "rect", x: 0, y: 0, w: im.width, h: im.height };
          else if (args.kind === "invert") im.selection = { ...im.selection, invert: !im.selection.invert };
          else if (args.kind === "lasso") {
            if (!Array.isArray(args.points) || args.points.length < 3) throw new Error("A lasso needs 3 or more points.");
            im.selection = { kind: "lasso", points: args.points };
          } else {
            if ([args.x, args.y, args.w, args.h].some((v) => typeof v !== "number")) throw new Error("rect and ellipse need x, y, w and h.");
            im.selection = { kind: args.kind, x: args.x, y: args.y, w: args.w, h: args.h };
          }
          s.image = imagedoc.resolveDoc(im);
          return "Done.";
        });
      }
      if (args.kind === "invert" && !img.selection) throw new Error("Nothing is selected to invert.");
      return imageEdit(ctx, `Select ${args.kind}${mode !== "replace" ? ` (${mode})` : ""}`, "select", args);
    },
  },
  {
    name: "image_fill",
    group: "image",
    description: "Fill with a color on a layer: the whole selection (or whole layer with none), or with x,y a paint-bucket fill of the similar area around that point (tolerance 0-255). clear: true erases instead of filling.",
    input_schema: obj({ color: str("A color like #ff8800 or rgba(0,0,0,0.5)"), x: num("Bucket point"), y: num("Bucket point"), tolerance: num("Bucket: 0-255, default 32"), layer: str("Layer id (default active)"), clear: { type: "boolean", description: "Erase instead (default false)" } }),
    run: (ctx, args) => {
      needImage(ctx.ws);
      if (!args.clear && !args.color) throw new Error("Give a color, or clear: true.");
      return imageEdit(ctx, args.clear ? "Clear" : `Fill ${args.color}`, "fill", args);
    },
  },
  {
    name: "image_draw",
    group: "image",
    description:
      "Draw clean vector shapes onto a layer, inside the selection if there is one. This is how you redraw a rough sketch neatly. Each shape: kind path (d = SVG path data, curves welcome), line, polyline, polygon (points), rect, ellipse, or brush (points, a freehand stroke). Style each with fill and/or stroke (colors), width, opacity, cap/join, dash, blur (soft edges), and an optional gradient fill {type: linear|radial, x1,y1,x2,y2 (or cx,cy,r), stops: [[0,'#fff'],[1,'#000']]}. new_layer draws on a fresh layer with that name.",
    input_schema: obj(
      {
        shapes: {
          type: "array",
          minItems: 1,
          maxItems: 400,
          description: "Shapes, drawn in order",
          items: obj({
            kind: str("Shape", { enum: ["path", "line", "polyline", "polygon", "rect", "ellipse", "brush"] }),
            d: str("SVG path data, for path"),
            points: { type: "array", items: { type: "array", items: { type: "number" } }, description: "[[x,y], ...]" },
            x: num("rect/ellipse left"),
            y: num("rect/ellipse top"),
            w: num("Width"),
            h: num("Height"),
            radius: num("rect corner radius"),
            fill: str("Fill color"),
            stroke: str("Stroke color"),
            width: num("Stroke width, px"),
            opacity: num("0 to 1"),
            cap: str("Line cap", { enum: ["round", "butt", "square"] }),
            join: str("Line join", { enum: ["round", "miter", "bevel"] }),
            dash: { type: "array", items: { type: "number" }, description: "Dash pattern, px" },
            blur: num("Soften edges, px"),
            gradient: { type: "object", description: "Gradient fill: {type, x1, y1, x2, y2 | cx, cy, r, stops}" },
            erase: { type: "boolean", description: "Erase along this shape instead of painting" },
            hard: { type: "boolean", description: "Hard pixel edges with no anti-aliasing, like a pencil (default false)" },
          }, ["kind"]),
        },
        layer: str("Layer id (default active)"),
        new_layer: str("Draw on a new layer with this name, above the active one"),
      },
      ["shapes"],
    ),
    run: (ctx, args) => {
      needImage(ctx.ws);
      return imageEdit(ctx, `Draw ${args.shapes.length} shape${args.shapes.length === 1 ? "" : "s"}${args.new_layer ? ` on ${args.new_layer}` : ""}`, "draw", args);
    },
  },
  {
    name: "image_text",
    group: "image",
    description: "Write text onto a layer (default: a new text layer, which ignores the selection). Lines split on \\n.",
    input_schema: obj({ text: str("The text"), x: num("Left (or center/right edge by align)"), y: num("Top"), size: num("Font size px, default 48"), font: str("Font family, default sans-serif"), color: str("Color, default black"), weight: str("normal or bold", { enum: ["normal", "bold"] }), italic: { type: "boolean", description: "Italic" }, align: str("Alignment", { enum: ["left", "center", "right"] }), stroke: str("Outline color"), stroke_width: num("Outline px"), layer: str("Draw on this layer instead of a new one") }, ["text", "x", "y"]),
    run: (ctx, args) => {
      needImage(ctx.ws);
      return imageEdit(ctx, `Text "${args.text.slice(0, 30)}"`, "text", args);
    },
  },
  {
    name: "image_adjust",
    group: "image",
    description:
      "Adjust colors on a layer, inside the selection if any. brightness_contrast (brightness, contrast: -100..100), hue_saturation (hue -180..180, saturation and lightness -100..100), levels (black 0-255, white 0-255, gamma 0.1-10), curves (points [[in,out],...] 0-255), invert, grayscale, sepia, threshold (level 0-255), posterize (levels 2-32), color_balance (red, green, blue -100..100), vibrance (amount -100..100).",
    input_schema: obj({
      kind: str("Adjustment", { enum: ["brightness_contrast", "hue_saturation", "levels", "curves", "invert", "grayscale", "sepia", "threshold", "posterize", "color_balance", "vibrance"] }),
      brightness: num("-100..100"), contrast: num("-100..100"), hue: num("-180..180"), saturation: num("-100..100"), lightness: num("-100..100"),
      black: num("0-255"), white: num("0-255"), gamma: num("0.1-10"),
      points: { type: "array", items: { type: "array", items: { type: "number" } }, description: "Curve points [[in,out],...]" },
      level: num("threshold 0-255 or posterize 2-32"), red: num("-100..100"), green: num("-100..100"), blue: num("-100..100"), amount: num("-100..100"),
      layer: str("Layer id (default active)"),
    }, ["kind"]),
    run: (ctx, args) => {
      needImage(ctx.ws);
      return imageEdit(ctx, `Adjust ${args.kind.replace(/_/g, " ")}`, "adjust", args);
    },
  },
  {
    name: "image_filter",
    group: "image",
    description: "Filter a layer, inside the selection if any: blur (radius px), sharpen (amount 0-5), noise (amount 0-100), pixelate (size px), edges, emboss.",
    input_schema: obj({ kind: str("Filter", { enum: ["blur", "sharpen", "noise", "pixelate", "edges", "emboss"] }), radius: num("blur radius px"), amount: num("strength"), size: num("pixelate block px"), layer: str("Layer id (default active)") }, ["kind"]),
    run: (ctx, args) => {
      needImage(ctx.ws);
      return imageEdit(ctx, `Filter ${args.kind}`, "filter", args);
    },
  },
  {
    name: "image_transform",
    group: "image",
    description:
      "Change the image or a layer's geometry. Whole image: crop (x,y,w,h, or the selection's box with none given), resize (width/height, keeps the shape if one is missing), canvas_size (width, height, anchor), rotate (degrees 90, 180, 270), flip (direction horizontal|vertical). One layer: layer_scale (scale, or width/height), layer_rotate (any degrees, about its center), layer_flip (direction).",
    input_schema: obj({
      kind: str("Transform", { enum: ["crop", "resize", "canvas_size", "rotate", "flip", "layer_scale", "layer_rotate", "layer_flip"] }),
      x: num("crop left"), y: num("crop top"), w: num("crop width"), h: num("crop height"),
      width: num("New width px"), height: num("New height px"), scale: num("layer_scale factor, 1 = same"),
      degrees: num("Rotation"), direction: str("Flip direction", { enum: ["horizontal", "vertical"] }),
      anchor: str("canvas_size anchor", { enum: ["center", "top-left", "top", "top-right", "left", "right", "bottom-left", "bottom", "bottom-right"] }),
      layer: str("Layer id for layer_ kinds (default active)"),
    }, ["kind"]),
    run: (ctx, args) => {
      needImage(ctx.ws);
      return imageEdit(ctx, `Transform ${args.kind.replace(/_/g, " ")}`, "transform", args);
    },
  },
  {
    name: "image_export",
    group: "image",
    description: "Save the image (all visible layers) to the media pane as PNG, JPEG or WebP.",
    input_schema: obj({ format: str("File type, default png", { enum: ["png", "jpeg", "webp"] }), quality: num("JPEG/WebP quality 0-1, default 0.92"), name: str("File name") }),
    run: async ({ ws, by, assetDir }, { format = "png", quality = 0.92, name } = {}) => {
      const img = needImage(ws);
      const r = await imagedoc.ask("export", { doc: img, format, quality });
      const { buf } = imagedoc.decodeImage(r.images?.[0]?.data);
      const ext = format === "jpeg" ? "jpg" : format;
      const base = (name || img.title || "image").replace(/\.[a-z0-9]+$/i, "").replace(/[^\w.\- ]+/g, "_").slice(0, 80) + "." + ext;
      const file = `${Date.now().toString(36)}-${base}`;
      fs.writeFileSync(path.join(assetDir, file), buf);
      return ws.mutate(`Export ${base}`, by, (s) => {
        const id = "a" + (s.assets.length ? Math.max(...s.assets.map((a) => Number(a.id.slice(1)))) + 1 : 1);
        s.assets.push({ id, name: base, type: "image", url: `assets/${encodeURIComponent(file)}` });
        return `Saved ${base} to the media pane as ${id} (${Math.round(buf.length / 1024)} KB).`;
      });
    },
  },
  {
    name: "image_ai_redraw",
    group: "image",
    description:
      "Optional AI redraw on this computer's GPU (local ComfyUI with ControlNet scribble; off unless set up). Takes a sketch layer (dark lines on a light or clear background) and paints a finished picture that follows its shapes, described by prompt, onto a new layer above it. Use it when the person wants a painted or photo-like result; for clean line art or flat shapes, redraw with image_draw yourself instead. Look at the result after.",
    input_schema: obj({
      prompt: str("What the finished picture shows and its style, in detail (like: a friendly cartoon face, clean bold outlines, flat pastel colors)"),
      negative: str("What to avoid (optional)"),
      layer: str("The sketch layer (default: the active layer); use 'all' for everything visible"),
      strength: num("How closely to follow the sketch, 0-2 (default 0.9)"),
      steps: num("Sampling steps, 4-80 (default 25)"),
      seed: num("Seed, for a repeatable result"),
      hide_sketch: { type: "boolean", description: "Hide the sketch layer after (default true)" },
    }, ["prompt"]),
    run: async (ctx, args) => {
      const img = needImage(ctx.ws);
      if (!airedraw.ENABLED) throw new Error(airedraw.SETUP_HELP);
      const layer = args.layer === "all" ? null : args.layer || img.active;
      if (layer && !img.layers.some((l) => l.id === layer)) throw new Error(`No layer ${layer}. Call image_get for ids.`);
      const shot = await imagedoc.ask("look", { doc: img, layer, size: 768, background: "#ffffff", format: "png" });
      const { buf } = imagedoc.decodeImage(shot.images?.[0]?.data);
      const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
      const round8 = (v) => Math.max(256, Math.round(v / 8) * 8);
      const out = await airedraw.redraw({ sketch: buf, width: round8(w), height: round8(h), prompt: args.prompt, negative: args.negative, seed: args.seed, steps: args.steps, strength: args.strength });
      const ext = out.buf.readUInt32BE(0) === 0x89504e47 ? "png" : "jpg";
      const file = `ai-redraw-${Date.now().toString(36)}.${ext}`;
      fs.writeFileSync(path.join(ctx.assetDir, file), out.buf);
      const info = await imageEdit(ctx, "AI redraw", "place", { url: `assets/${encodeURIComponent(file)}`, name: "AI redraw", x: 0, y: 0, w: img.width, h: img.height });
      if (layer && args.hide_sketch !== false)
        ctx.ws.mutate("Hide the sketch", ctx.by, (s) => {
          const im = structuredClone(s.image);
          const l = im.layers.find((x) => x.id === layer);
          if (l) l.visible = false;
          s.image = imagedoc.resolveDoc(im);
          return "ok";
        });
      return `${info} Made by ComfyUI (seed ${out.seed}; same seed and prompt gives the same picture).${layer && args.hide_sketch !== false ? ` The sketch ${layer} is hidden.` : ""} Look at it with image_look.`;
    },
  },
  {
    name: "image_close",
    group: "image",
    description: "Close the open image (undo brings it back).",
    input_schema: obj({}),
    run: ({ ws, by }) => {
      needImage(ws);
      return ws.mutate("Close image", by, (s) => {
        s.image = null;
        return "Closed.";
      });
    },
  },

  // ---- PM chat: media and the layout ----
  {
    name: "chat_show_media",
    group: "chat",
    description:
      "Show pictures, audio or video in your chat reply, so the person sees them right there and can pop them out to zoom, play, download or add to the media pane. Each source is a media pane asset id (a12), a file on this computer (a full path, or one inside an imported project), a viewport picture (api/look/...), or an http(s) address. Use it whenever showing beats describing: a render, a texture, a clip, a sound.",
    input_schema: obj(
      {
        items: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          description: "What to show, in order",
          items: obj({ source: str("Asset id, file path, api/look/... picture or http(s) address"), caption: str("A few words under it"), type: str("image, video or audio, if the name doesn't make it clear", { enum: ["image", "video", "audio"] }) }, ["source"]),
        },
        add_to_media: { type: "boolean", description: "Also add each one to the media pane (default false)" },
      },
      ["items"],
    ),
    run: ({ ws, by, assetDir }, { items, add_to_media = false }) => {
      const media = items.map((it) => ({ ...chatMedia(ws, assetDir, it), caption: it.caption ? String(it.caption).slice(0, 200) : "" }));
      let added = [];
      if (add_to_media) {
        const fresh = media.filter((m) => !m.asset);
        // Viewport pictures are pruned after a week, so the media pane gets its own copy.
        for (const m of fresh) {
          if (!m.url.startsWith("api/look/")) continue;
          const name = m.url.slice("api/look/".length);
          const file = `look-${name}`;
          fs.copyFileSync(viewer.lookFile(name), path.join(assetDir, file));
          m.url = `assets/${encodeURIComponent(file)}`;
          m.name = `viewport-${name}`;
        }
        if (fresh.length)
          ws.mutate(`Add ${fresh.length} from the chat to the media pane`, by, (st) => {
            for (const m of fresh) {
              const id = "a" + (st.assets.length ? Math.max(...st.assets.map((a) => Number(a.id.slice(1)))) + 1 : 1);
              st.assets.push({ id, name: m.name, type: m.type, url: m.url });
              m.asset = id;
              added.push(id);
            }
            return "ok";
          });
      }
      const list = media.map((m) => `${m.type} "${m.name}"${m.asset ? ` (${m.asset})` : ""}`).join(", ");
      return { text: `Showing in the chat: ${list}.${added.length ? ` Added to the media pane as ${added.join(", ")}.` : ""}`, images: [], media };
    },
  },
  {
    name: "ui_set_pane",
    group: "ui",
    description: "Open or close a pane of the Studio layout in the person's open tabs: the left pane (Page / History / Commands), the bottom media pane, or the PM chat itself.",
    input_schema: obj({ pane: str("Which pane", { enum: ["left", "media", "pm"] }), open: { type: "boolean", description: "true to open, false to close" } }, ["pane", "open"]),
    run: (_ctx, { pane, open }) => {
      const tabs = viewer.notify("ui_pane", { pane, open: !!open });
      return tabs ? `${open ? "Opened" : "Closed"} the ${pane} pane.` : "No Studio tab is open, so there's no layout to change.";
    },
  },

  // ---- Assets / media pane ----
  {
    name: "asset_list",
    group: "assets",
    description: "List the assets in the media pane.",
    input_schema: obj({}),
    run: ({ ws }) => ws.state.assets.map((a) => `${a.id} ${a.type} "${a.name}" ${a.url}`).join("\n") || "No assets yet.",
  },
  {
    name: "asset_add_url",
    group: "assets",
    description: "Add an asset to the media pane by web address (an image, video or audio file). It is linked, not downloaded.",
    input_schema: obj({ url: str("https address of the file"), name: str("Display name"), type: str("Kind", { enum: ["image", "video", "audio", "model", "other"] }) }, ["url", "type"]),
    run: ({ ws, by }, { url, name, type }) => {
      if (!/^https?:\/\//i.test(url) && !url.startsWith("assets/")) throw new Error("Use an http(s) address.");
      return ws.mutate(`Add asset ${name || url}`, by, (s) => {
        const id = "a" + (s.assets.length ? Math.max(...s.assets.map((a) => Number(a.id.slice(1)))) + 1 : 1);
        s.assets.push({ id, name: name || url.split("/").pop(), type, url });
        return `Added ${id}.`;
      });
    },
  },
  {
    name: "asset_remove",
    group: "assets",
    description: "Remove an asset from the media pane (the page keeps any copy already placed on it).",
    input_schema: obj({ id: str("Asset id, like a3") }, ["id"]),
    run: ({ ws, by }, { id }) =>
      ws.mutate(`Remove asset ${id}`, by, (s) => {
        const i = s.assets.findIndex((a) => a.id === id);
        if (i < 0) throw new Error(`No asset ${id}.`);
        s.assets.splice(i, 1);
        return `Removed ${id}.`;
      }),
  },
  {
    name: "asset_place",
    group: "assets",
    description: "Place an asset on the page (an <img>, <video> or <audio>), the same as dragging it from the media pane onto an element.",
    input_schema: obj({ asset_id: str("Asset id"), target_id: str("Element id"), position: str("Where", { enum: POSITIONS }) }, ["asset_id", "target_id"]),
    run: ({ ws, by }, { asset_id, target_id, position = "append" }) => {
      const asset = ws.state.assets.find((a) => a.id === asset_id);
      if (!asset) throw new Error(`No asset ${asset_id}.`);
      return ws.editPage(`Place ${asset.name} ${position} ${target_id}`, by, (doc) => {
        const el = web.mustGet(doc, target_id);
        let pos = position;
        if (el.tagName === "IMG" || el.tagName === "VIDEO" || el.tagName === "AUDIO") {
          if (pos === "append" || pos === "prepend") {
            // Dropping media onto media swaps the source.
            el.setAttribute("src", asset.url);
            return `Swapped the source of ${target_id} to ${asset.name}.`;
          }
        }
        if (el === doc.body && (pos === "before" || pos === "after")) pos = "append";
        insertNodes(el, pos, web.fragment(doc, assetTag(asset)));
        return `Placed ${asset.name} ${pos} ${target_id}.`;
      });
    },
  },

  // ---- Flow view ----
  {
    name: "flow_add_box",
    group: "flow",
    description: "Add a box (a step) to the flow view. Kinds are free text for now, like 'prompt', 'image', 'page', 'note'.",
    input_schema: obj({ title: str("Box title"), kind: str("Box kind"), notes: str("What the step does"), x: num("X position"), y: num("Y position") }, ["title"]),
    run: ({ ws, by }, { title, kind = "step", notes = "", x, y }) =>
      ws.mutate(`Add flow box "${title}"`, by, (s) => {
        const id = "b" + s.flow.nextId++;
        const n = s.flow.boxes.length;
        s.flow.boxes.push({ id, title, kind, notes, x: x ?? 40 + (n % 4) * 220, y: y ?? 40 + Math.floor(n / 4) * 140 });
        return `Added box ${id}.`;
      }),
  },
  {
    name: "flow_update_box",
    group: "flow",
    description: "Change a flow box's title, kind, notes or position.",
    input_schema: obj({ id: str("Box id"), title: str("Title"), kind: str("Kind"), notes: str("Notes"), x: num("X"), y: num("Y") }, ["id"]),
    run: ({ ws, by }, { id, ...changes }) =>
      ws.mutate(changes.x !== undefined || changes.y !== undefined ? `Move flow box ${id}` : `Edit flow box ${id}`, by, (s) => {
        const box = s.flow.boxes.find((b) => b.id === id);
        if (!box) throw new Error(`No box ${id}.`);
        for (const [k, v] of Object.entries(changes)) if (v !== undefined) box[k] = v;
        return `Updated ${id}.`;
      }),
  },
  {
    name: "flow_connect",
    group: "flow",
    description: "Draw an arrow from one flow box to another.",
    input_schema: obj({ from: str("Box id the arrow starts at"), to: str("Box id the arrow ends at") }, ["from", "to"]),
    run: ({ ws, by }, { from, to }) =>
      ws.mutate(`Connect ${from} → ${to}`, by, (s) => {
        if (!s.flow.boxes.some((b) => b.id === from) || !s.flow.boxes.some((b) => b.id === to)) throw new Error("Both boxes must exist.");
        if (from === to) throw new Error("A box can't connect to itself.");
        if (!s.flow.links.some((l) => l.from === from && l.to === to)) s.flow.links.push({ from, to });
        return `Connected ${from} → ${to}.`;
      }),
  },
  {
    name: "flow_disconnect",
    group: "flow",
    description: "Remove the arrow between two flow boxes.",
    input_schema: obj({ from: str("Start box id"), to: str("End box id") }, ["from", "to"]),
    run: ({ ws, by }, { from, to }) =>
      ws.mutate(`Disconnect ${from} → ${to}`, by, (s) => {
        s.flow.links = s.flow.links.filter((l) => !(l.from === from && l.to === to));
        return "Done.";
      }),
  },
  {
    name: "flow_remove_box",
    group: "flow",
    description: "Delete a flow box and its arrows.",
    input_schema: obj({ id: str("Box id") }, ["id"]),
    run: ({ ws, by }, { id }) =>
      ws.mutate(`Remove flow box ${id}`, by, (s) => {
        if (!s.flow.boxes.some((b) => b.id === id)) throw new Error(`No box ${id}.`);
        s.flow.boxes = s.flow.boxes.filter((b) => b.id !== id);
        s.flow.links = s.flow.links.filter((l) => l.from !== id && l.to !== id);
        return `Removed ${id}.`;
      }),
  },
];

const byName = new Map(ACTIONS.map((a) => [a.name, a]));

function saveGlb(ws, by, assetDir, b64, name, label) {
  const safe = name.replace(/[^\w.\- ]+/g, "_").slice(0, 100);
  const file = `${Date.now().toString(36)}-${safe.endsWith(".glb") ? safe : safe + ".glb"}`;
  fs.writeFileSync(path.join(assetDir, file), Buffer.from(b64, "base64"));
  return ws.mutate(label, by, (s) => {
    const id = "a" + (s.assets.length ? Math.max(...s.assets.map((a) => Number(a.id.slice(1)))) + 1 : 1);
    s.assets.push({ id, name: safe, type: "model", url: `assets/${encodeURIComponent(file)}` });
    return `Saved as asset ${id} (${safe}). Use scene_add_model to put it in the scene.`;
  });
}

// A web picture has to be local before the tab can edit it (browsers lock pixels from other sites).
async function downloadImage(url, assetDir) {
  const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`Couldn't download ${url} (${r.status}).`);
  const type = r.headers.get("content-type") || "";
  if (!/^image\/(png|jpeg|gif|webp|bmp|svg\+xml|avif)/.test(type)) throw new Error(`${url} isn't a picture (${type || "unknown type"}).`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 60 * 1024 * 1024) throw new Error("That picture is over 60 MB.");
  const ext = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/bmp": "bmp", "image/svg+xml": "svg", "image/avif": "avif" }[type.split(";")[0]] || "png";
  const base = (decodeURIComponent(new URL(url).pathname.split("/").pop() || "web-image").replace(/\.[a-z0-9]+$/i, "").replace(/[^\w.\- ]+/g, "_").slice(0, 80) || "web-image") + "." + ext;
  const file = `web-${Date.now().toString(36)}-${base}`;
  fs.writeFileSync(path.join(assetDir, file), buf);
  return `assets/${encodeURIComponent(file)}`;
}

// Image mode helpers: pixel work happens in the open tab, then lands here as one step.
function needImage(ws) {
  if (!ws.state.image) throw new Error("No image is open. image_new makes one, image_open opens a picture.");
  return ws.state.image;
}
async function imageEdit({ ws, by }, label, op, args, { mode = false } = {}) {
  const r = await imagedoc.ask(op, { ...args, doc: ws.state.image });
  const doc = imagedoc.resolveDoc(r.doc, r.files);
  ws.mutate(label, by, (s) => {
    s.image = doc;
    return "ok";
  });
  if (mode && ws.state.mode !== "image")
    ws.setView((s) => {
      s.mode = "image";
      if (!TOOLS.image.includes(s.tool)) s.tool = TOOLS.image[0];
    });
  return r.info || `Done: ${label}.`;
}

// Small schema check, since tool inputs come from the model.
// Where a chat picture, sound or clip comes from, as something the browser can load.
const PC_FILES = (process.env.PM_BACKEND || "cli").toLowerCase() !== "api" && /^(1|true|yes|on)$/i.test(process.env.PM_FULL_ACCESS || "");
const MAX_CHAT_FILE = 2 * 1024 * 1024 * 1024;
const SHOWABLE = ["image", "video", "audio"];
function chatMedia(ws, assetDir, { source, type }) {
  const src = String(source || "").trim();
  const need = (t, what) => {
    const k = type || t;
    if (!SHOWABLE.includes(k)) throw new Error(`${what} isn't a picture, sound or video${t ? ` (it's ${t})` : ""}. Give the type if it is one.`);
    return k;
  };
  if (/^a\d+$/.test(src)) {
    const a = ws.state.assets.find((x) => x.id === src);
    if (!a) throw new Error(`No asset ${src}.`);
    return { url: a.url, type: need(a.type, src), name: a.name, asset: a.id };
  }
  if (/^https?:\/\//i.test(src)) {
    let name;
    try {
      name = decodeURIComponent(new URL(src).pathname.split("/").pop() || "") || src;
    } catch {
      throw new Error(`"${src}" isn't a web address.`);
    }
    return { url: src, type: need(projects.mediaType(name), src), name };
  }
  const look = src.match(/^(?:\/?api\/look\/|looks?:)(.+)$/);
  if (look) {
    if (!viewer.lookFile(look[1])) throw new Error(`No viewport picture ${look[1]} (they're kept a week).`);
    return { url: `api/look/${look[1]}`, type: "image", name: `viewport ${look[1]}` };
  }
  if (src.startsWith("assets/")) {
    const a = ws.state.assets.find((x) => x.url === src);
    if (a) return { url: a.url, type: need(a.type, src), name: a.name, asset: a.id };
    const f = path.join(assetDir, decodeURIComponent(src.slice(7)));
    if (!f.startsWith(assetDir + path.sep) || !fs.existsSync(f)) throw new Error(`No file ${src}.`);
    return { url: src, type: need(projects.mediaType(f), src), name: path.basename(f) };
  }
  // A file on this computer: anywhere with full access, otherwise inside an imported project.
  const abs = path.resolve(src.replace(/^~(?=\/|$)/, os.homedir()));
  const proj = (ws.state.projects || []).find((p) => p.root && (abs + "/").startsWith(path.resolve(p.root) + "/"));
  if (!PC_FILES && !proj) throw new Error("Full access is off, so I can show files from imported projects, the media pane, viewport pictures or web addresses, but not other folders on this computer.");
  for (const b of ["/proc", "/sys", "/dev", "/run", "/boot", "/etc"]) if (abs === b || abs.startsWith(b + "/")) throw new Error(`Studio doesn't show files from ${b}.`);
  if (projects.isSecret(abs)) throw new Error("Studio doesn't show files that may hold passwords or keys.");
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new Error(`No file at ${abs}.`);
  }
  if (!st.isFile()) throw new Error(`${abs} is a folder, not a file.`);
  if (st.size > MAX_CHAT_FILE) throw new Error(`${path.basename(abs)} is over 2 GB.`);
  const kind = need(projects.mediaType(abs), path.basename(abs));
  const base = path.basename(abs).replace(/[^\w.\- ]+/g, "_").slice(0, 100);
  const file = `chat-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}-${base}`;
  fs.copyFileSync(abs, path.join(assetDir, file));
  return { url: `assets/${encodeURIComponent(file)}`, type: kind, name: base };
}

function validate(input, schema) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return "Input must be an object.";
  for (const key of schema.required || []) if (input[key] === undefined || input[key] === null) return `Missing "${key}".`;
  for (const [key, val] of Object.entries(input)) {
    const spec = schema.properties?.[key];
    if (!spec) return `Unknown field "${key}".`;
    if (val === undefined || val === null) continue;
    const t = Array.isArray(val) ? "array" : typeof val;
    if (spec.type === "number" && t !== "number") return `"${key}" must be a number.`;
    if (spec.type === "string" && t !== "string") return `"${key}" must be a string.`;
    if (spec.type === "boolean" && t !== "boolean") return `"${key}" must be true or false.`;
    if (spec.type === "object" && t !== "object") return `"${key}" must be an object.`;
    if (spec.type === "array") {
      if (t !== "array") return `"${key}" must be a list.`;
      const unit = spec.items?.type === "number" ? "numbers" : "items";
      if (spec.minItems && val.length < spec.minItems) return `"${key}" needs ${spec.minItems} ${unit}.`;
      if (spec.maxItems && val.length > spec.maxItems) return `"${key}" takes ${spec.maxItems} ${unit}.`;
      if (spec.items?.type === "object")
        for (const item of val) {
          const e = validate(item, spec.items);
          if (e) return `In "${key}": ${e}`;
        }
      if (spec.items?.type === "number" && !val.every((n) => typeof n === "number" && Number.isFinite(n))) return `"${key}" must be numbers.`;
    }
    if (spec.enum && !spec.enum.includes(val)) return `"${key}" must be one of: ${spec.enum.join(", ")}.`;
  }
  return null;
}

// Returns { text, images }: images are pictures for the PM to see (viewport_look).
export async function runActionRich(ctx, name, input = {}) {
  const action = byName.get(name);
  if (!action) throw new Error(`Unknown command "${name}".`);
  const err = validate(input ?? {}, action.input_schema);
  if (err) throw new Error(err);
  const out = await action.run(ctx, input ?? {});
  if (out && typeof out === "object" && (Array.isArray(out.images) || Array.isArray(out.media))) return { text: String(out.text || ""), images: out.images || [], media: out.media || [] };
  return { text: typeof out === "string" ? out : JSON.stringify(out), images: [], media: [] };
}

export async function runAction(ctx, name, input = {}) {
  const { text, images } = await runActionRich(ctx, name, input);
  return images.length ? `${text}\n(${images.length} picture${images.length === 1 ? "" : "s"}: ${images.map((i) => `api/look/${i.file}`).join(", ")})` : text;
}

// The PM's tool list, built from the registry.
// withGroup keeps each tool's group, for picking a lead's tools.
export function toolDefs({ withGroup = false } = {}) {
  return ACTIONS.filter((a) => a.group !== "internal").map(({ name, group, description, input_schema }) => (withGroup ? { name, group, description, input_schema } : { name, description, input_schema }));
}

export function catalog() {
  return ACTIONS.filter((a) => a.group !== "internal").map(({ name, group, description, input_schema }) => ({ name, group, description, input_schema }));
}
