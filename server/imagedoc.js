// Image mode: a layered picture, like a small Photoshop document.
//
// The document lives in the workspace state as plain data (size, layers,
// selection), so undo, redo and the history panel work as everywhere else.
// Each layer's pixels are an immutable PNG under ANVIL_DATA/images, named by
// its hash; an edit writes new files and points the layer at them, so undo is
// only a pointer change. Pixel work runs in the open browser tab (canvas):
// the PM's commands are sent there, done, and the new layer files come back.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

let dir = null;
let send = null;
let tabCount = () => 0;
const pending = new Map();

export const BLENDS = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity"];
export const MAX_SIDE = 8192;
export const MAX_LAYERS = 64;

export function setup({ dir: d, broadcast, clients }) {
  dir = d;
  send = broadcast;
  tabCount = clients;
  fs.mkdirSync(dir, { recursive: true });
}

export function filePath(name) {
  if (!dir || !/^[a-f0-9]{24}\.png$/.test(String(name || ""))) return null;
  const f = path.join(dir, name);
  return fs.existsSync(f) ? f : null;
}

// Saves a PNG (base64 or data: URL) and returns its file name.
export function savePng(data) {
  const b64 = String(data || "").replace(/^data:image\/png;base64,/, "");
  const buf = Buffer.from(b64, "base64");
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error("Layer pixels must be PNG.");
  const name = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 24) + ".png";
  const f = path.join(dir, name);
  if (!fs.existsSync(f)) fs.writeFileSync(f, buf);
  return name;
}

const int = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Math.round(Number(v)))) : d);
const numIn = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Number(v))) : d);

function cleanSelection(sel, files) {
  if (!sel || typeof sel !== "object") return null;
  const k = sel.kind;
  const base = { kind: k, invert: !!sel.invert };
  if (k === "rect" || k === "ellipse") return { ...base, x: int(sel.x, -MAX_SIDE, MAX_SIDE, 0), y: int(sel.y, -MAX_SIDE, MAX_SIDE, 0), w: int(sel.w, 1, MAX_SIDE * 2, 1), h: int(sel.h, 1, MAX_SIDE * 2, 1) };
  if (k === "lasso" && Array.isArray(sel.points)) return { ...base, points: sel.points.slice(0, 4000).map((p) => [int(p?.[0], -MAX_SIDE, MAX_SIDE * 2, 0), int(p?.[1], -MAX_SIDE, MAX_SIDE * 2, 0)]) };
  if (k === "mask") {
    const file = resolveFile(sel.file, files);
    return file ? { ...base, file, bbox: sel.bbox && typeof sel.bbox === "object" ? { x: int(sel.bbox.x, 0, MAX_SIDE, 0), y: int(sel.bbox.y, 0, MAX_SIDE, 0), w: int(sel.bbox.w, 0, MAX_SIDE, 0), h: int(sel.bbox.h, 0, MAX_SIDE, 0) } : null } : null;
  }
  return null;
}

function resolveFile(ref, files) {
  if (ref == null || ref === "") return null;
  const s = String(ref);
  if (s.startsWith("new:")) {
    const data = files?.[s.slice(4)];
    if (!data) throw new Error(`Missing pixels for ${s}.`);
    return savePng(data);
  }
  if (!filePath(s)) throw new Error(`Unknown layer file ${s}.`);
  return s;
}

// Checks a document from a browser and saves any new pixels. Returns clean data.
export function resolveDoc(doc, files = {}) {
  if (doc === null) return null;
  if (!doc || typeof doc !== "object") throw new Error("No image document.");
  const width = int(doc.width, 1, MAX_SIDE, 0);
  const height = int(doc.height, 1, MAX_SIDE, 0);
  if (!width || !height) throw new Error("The image needs a width and height.");
  const layers = (Array.isArray(doc.layers) ? doc.layers : []).slice(0, MAX_LAYERS).map((l, i) => ({
    id: /^L\d+$/.test(l?.id) ? l.id : `L${i + 1}`,
    name: String(l?.name || `Layer ${i + 1}`).slice(0, 80),
    file: resolveFile(l?.file, files),
    x: int(l?.x, -MAX_SIDE * 2, MAX_SIDE * 2, 0),
    y: int(l?.y, -MAX_SIDE * 2, MAX_SIDE * 2, 0),
    w: int(l?.w, 0, MAX_SIDE * 2, 0),
    h: int(l?.h, 0, MAX_SIDE * 2, 0),
    opacity: numIn(l?.opacity, 0, 1, 1),
    blend: BLENDS.includes(l?.blend) ? l.blend : "normal",
    visible: l?.visible !== false,
    locked: !!l?.locked,
  }));
  const ids = new Set();
  for (const l of layers) {
    if (ids.has(l.id)) throw new Error(`Two layers are called ${l.id}.`);
    ids.add(l.id);
  }
  return {
    title: String(doc.title || "Untitled").slice(0, 120),
    width,
    height,
    layers,
    active: ids.has(doc.active) ? doc.active : layers[layers.length - 1]?.id || null,
    selection: cleanSelection(doc.selection, files),
    color: /^#[0-9a-f]{6}$/i.test(doc.color) ? doc.color : "#000000",
    color2: /^#[0-9a-f]{6}$/i.test(doc.color2) ? doc.color2 : "#ffffff",
    nextId: Math.max(int(doc.nextId, 1, 100000, 1), ...layers.map((l) => Number(l.id.slice(1)) + 1)),
    source: doc.source ? String(doc.source).slice(0, 300) : null,
  };
}

export function summary(img) {
  if (!img) return "No image open. image_new makes a blank one; image_open opens a picture from the media pane.";
  const sel = img.selection;
  const selText = !sel ? "none" : sel.kind === "rect" || sel.kind === "ellipse" ? `${sel.kind} x${sel.x} y${sel.y} ${sel.w}×${sel.h}` : sel.kind === "lasso" ? `lasso of ${sel.points.length} points` : `mask${sel.bbox ? ` around x${sel.bbox.x} y${sel.bbox.y} ${sel.bbox.w}×${sel.bbox.h}` : ""}`;
  return [
    `Image "${img.title}", ${img.width}×${img.height} px. Active layer ${img.active || "none"}. Selection: ${selText}${sel?.invert ? " (inverted)" : ""}.`,
    `Layers, bottom to top:`,
    ...img.layers.map((l) => `- ${l.id} "${l.name}"${l.visible ? "" : " (hidden)"}${l.locked ? " (locked)" : ""}: ${l.file ? `${l.w}×${l.h} at ${l.x},${l.y}` : "empty"}, opacity ${Math.round(l.opacity * 100)}%, ${l.blend}`),
  ].join("\n");
}

export function tabsOpen() {
  return tabCount();
}

// Ask the open tab to do pixel work. Resolves with { doc, files, info, images }.
export function ask(op, args = {}, timeoutMs = 90000) {
  if (!send || !tabCount()) return Promise.reject(new Error("Image editing runs in the Studio tab, and no tab is open. Ask the person to open Studio."));
  const id = `img${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("The Studio tab didn't finish the image edit in time. It may be in the background; try again."));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    send("image_op", { id, op, args });
  });
}

export function answer(body) {
  const p = pending.get(body?.id);
  if (!p) return false;
  pending.delete(body.id);
  clearTimeout(p.timer);
  if (body.error) p.reject(new Error(body.error));
  else p.resolve(body);
  return true;
}

// Composite PNGs the browser sent for "look" and export.
export function decodeImage(data) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s.exec(String(data || ""));
  if (!m) throw new Error("Bad picture from the tab.");
  return { mime: m[1], buf: Buffer.from(m[2], "base64") };
}
