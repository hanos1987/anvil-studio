// The workspace: one shared state for every connected window (desktop app,
// browser, the PM). Every change goes through mutate(), which
// records a named, undoable history step and tells every client.
import fs from "node:fs";
import * as clock from "./clock.js";
import path from "node:path";
import { EventEmitter } from "node:events";
import * as web from "./web.js";
import * as scene from "./scene.js";
import * as docmod from "./doc.js";
import * as imagedoc from "./imagedoc.js";

export const MODES = ["doc", "web", "image", "app", "3d", "cad"];
export const TOOLS = {
  doc: ["text"],
  web: ["select", "interact", "text"],
  image: ["move", "brush", "pencil", "eraser", "fill", "rect_select", "ellipse_select", "lasso", "wand", "crop", "text", "eyedropper", "hand"],
  app: ["select", "interact"],
  "3d": ["select", "move", "rotate", "scale"],
  cad: ["select", "measure"],
};

const MAX_HISTORY = 200;

function freshState() {
  const state = {
    mode: "doc",
    tool: "text",
    selected: null, // element id in Web mode
    selected3d: null, // object id in 3D mode
    measured: {}, // model sizes the browser measured, by object id
    rev: 0, // bumps on every content change, so previews know to reload
    doc: docmod.freshDoc(),
    web: { html: web.STARTER_PAGE, nextId: 1 },
    assets: [],
    flow: { boxes: [], links: [], nextId: 1 },
    scene: scene.freshScene(),
    image: null, // Image mode's open picture (imagedoc.js)
    pm: { model: "claude-sonnet-5-5", effort: "medium" },
    projects: [], // imported projects: where they live, not undoable
  };
  const doc = web.load(state.web.html);
  web.tagAll(doc, state.web);
  state.web.html = web.serialize(doc);
  return state;
}

// The part of the state that undo rolls back. Mode, tool, selection and the
// PM model are view settings, so they are not part of a history step.
function contentOf(state) {
  return JSON.stringify({ doc: state.doc, web: state.web, assets: state.assets, flow: state.flow, scene: state.scene, image: state.image ?? null });
}

export class Workspace extends EventEmitter {
  constructor(dataDir) {
    super();
    this.dataDir = dataDir;
    this.file = path.join(dataDir, "workspace.json");
    this.history = [];
    this.redoStack = [];
    this.stepId = 1;
    this.load();
  }

  load() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8"));
      const hadDoc = !!saved.state?.doc;
      this.state = { ...freshState(), ...saved.state };
      // Workspaces from before Doc mode: land on the new blank doc once.
      if (!hadDoc) {
        this.state.mode = "doc";
        this.state.tool = "text";
      }
      this.history = saved.history || [];
      this.redoStack = saved.redoStack || [];
      this.stepId = saved.stepId || this.history.length + 1;
    } catch {
      this.state = freshState();
    }
  }

  save() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      const body = JSON.stringify({ state: this.state, history: this.history, redoStack: this.redoStack, stepId: this.stepId });
      fs.writeFileSync(this.file + ".tmp", body);
      fs.renameSync(this.file + ".tmp", this.file);
    }, 150);
  }

  changed(kind = "state") {
    this.save();
    this.emit("change", kind);
  }

  // View change (mode, tool, selection): no history step.
  setView(fn) {
    fn(this.state);
    this.changed("view");
  }

  // Content change: named, undoable.
  // opts.coalesce: a key; back-to-back changes with the same key and author
  // within a minute merge into one step (typing in the doc autosaves often).
  mutate(label, by, fn, opts = {}) {
    const before = contentOf(this.state);
    const result = fn(this.state);
    const after = contentOf(this.state);
    if (before === after) return result; // nothing actually changed
    const last = this.history[this.history.length - 1];
    if (opts.coalesce && last && last.coalesce === opts.coalesce && last.by === by && !this.redoStack.length && Date.now() - Date.parse(last.at) < 60000) {
      last.at = new Date().toISOString();
      this.state.rev++;
      this.changed("content");
      return result;
    }
    this.history.push({ id: this.stepId++, label, by, at: new Date().toISOString(), before, ...(opts.coalesce ? { coalesce: opts.coalesce } : {}) });
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.redoStack = [];
    this.state.rev++;
    this.changed("content");
    return result;
  }

  // Load the page, let fn edit the DOM, re-tag ids, store it back.
  editPage(label, by, fn) {
    return this.mutate(label, by, (s) => {
      const doc = web.load(s.web.html);
      const result = fn(doc);
      web.tagAll(doc, s.web);
      s.web.html = web.serialize(doc);
      return result;
    });
  }

  page() {
    return web.load(this.state.web.html);
  }

  undo() {
    const step = this.history.pop();
    if (!step) return null;
    this.redoStack.push({ ...step, before: contentOf(this.state) });
    Object.assign(this.state, JSON.parse(step.before));
    this.state.rev++;
    this.changed("content");
    return step;
  }

  redo() {
    const step = this.redoStack.pop();
    if (!step) return null;
    this.history.push({ ...step, before: contentOf(this.state) });
    Object.assign(this.state, JSON.parse(step.before));
    this.state.rev++;
    this.changed("content");
    return step;
  }

  // What every client gets over the wire.
  publicState() {
    const doc = this.page();
    return {
      mode: this.state.mode,
      tool: this.state.tool,
      tools: TOOLS[this.state.mode] || [],
      modes: MODES,
      selected: this.state.selected,
      selectedInfo: this.state.selected && web.byId(doc, this.state.selected) ? web.elementInfo(web.byId(doc, this.state.selected)) : null,
      rev: this.state.rev,
      doc: { title: this.state.doc.title, html: this.state.doc.html, ...docmod.stats(this.state.doc) },
      pageTitle: web.pageTitle(doc),
      outline: web.outline(doc, 12, 400),
      assets: this.state.assets,
      flow: this.state.flow,
      scene: this.state.scene,
      selected3d: this.state.selected3d,
      image: this.state.image || null,
      sceneText: scene.sceneText(this.state.scene, this.state.measured, this.state.selected3d),
      pm: this.state.pm,
      projects: (this.state.projects || []).map(({ id, name, root, source, files }) => ({ id, name, root, source, files })),
      history: this.history.slice(-60).map(({ id, label, by, at }) => ({ id, label, by, at })),
      canUndo: this.history.length > 0,
      canRedo: this.redoStack.length > 0,
    };
  }

  // get_state(): the workspace as text, for the PM.
  stateText() {
    const s = this.state;
    const doc = this.page();
    const sel = s.selected ? web.byId(doc, s.selected) : null;
    const lines = [
      clock.nowLine(),
      `Mode: ${s.mode} | Cursor tool: ${s.tool} (tools in this mode: ${(TOOLS[s.mode] || []).join(", ")})`,
      `PM model: ${s.pm.model}, effort ${s.pm.effort}`,
      `Selected: ${sel ? web.describe(sel) : "nothing"}`,
      `Document: "${s.doc.title}", ${docmod.stats(s.doc).words} words in ${docmod.stats(s.doc).blocks} blocks`,
      `Page: "${web.pageTitle(doc)}", ${doc.body.querySelectorAll("*").length} elements in body`,
      `Assets (${s.assets.length}): ${s.assets.map((a) => `${a.id} ${a.type} "${a.name}"`).join("; ") || "none"}`,
      `Projects (${(s.projects || []).length}): ${(s.projects || []).map((p) => `${p.id} "${p.name}" at ${p.root}`).join("; ") || "none; project_find and project_import bring one in"}`,
      `Flow: ${s.flow.boxes.length} boxes, ${s.flow.links.length} links`,
      `3D scene: ${s.scene.objects.length} objects, selected ${s.selected3d || "nothing"}`,
      `Image: ${s.image ? `"${s.image.title}" ${s.image.width}×${s.image.height}, ${s.image.layers.length} layers` : "none open"}`,
      `Last steps: ${this.history.slice(-5).map((h) => `#${h.id} ${h.label} (${h.by})`).join("; ") || "none"}`,
      "",
      ...(s.mode === "doc"
        ? ["Document blocks (call doc_get for the latest):", docmod.outline(s.doc, 160)]
        : s.mode === "image"
        ? ["Image (call image_get for the latest, image_look to see it):", imagedoc.summary(s.image)]
        : s.mode === "3d"
        ? ["3D scene (call scene_get for the latest, viewport_look to see what the person sees):", scene.sceneText(s.scene, s.measured, s.selected3d)]
        : ["Page outline (depth 3; call web_get_outline for more):", web.outline(doc, 3, 120)]),
    ];
    return lines.join("\n");
  }
}
