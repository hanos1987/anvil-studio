// PM vision: the server asks an open Studio tab to render the 3D viewport to
// a picture, and hands the picture to the PM. The first tab to answer wins.
import fs from "node:fs";
import path from "node:path";

let send = null; // (event, data) => void, set by index.js
let tabCount = () => 0;
let looksDir = null;
const pending = new Map(); // id -> { resolve, reject, timer }

export function setup({ broadcast, clients, dir }) {
  send = broadcast;
  tabCount = clients;
  looksDir = dir;
  fs.mkdirSync(dir, { recursive: true });
}

// Tell every open tab something (UI changes the PM asks for).
export function notify(event, data) {
  if (send) send(event, data);
  return tabCount();
}

export function tabsOpen() {
  return tabCount();
}

// Ask the browser for pictures. opts go to the viewport as they are.
export function capture(opts, timeoutMs = 20000) {
  if (!send || !tabCount()) {
    return Promise.reject(Object.assign(new Error("No Studio tab is open in a browser, so there's no viewport to look at. Ask the person to open Studio, or read the scene as data with scene_get."), { noTab: true }));
  }
  const id = `cap${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("The open Studio tab didn't send a picture in time. It may be in the background or still loading models; try again, or use scene_get."));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    send("capture", { id, ...opts });
  });
}

// The browser's answer: { id, images: [{ label, data (base64 jpeg/png), mime }], info, error }
// Keeps a picture the PM looked at; returns its file name under api/look/.
export function saveLook(data, mime) {
  const ext = mime.split("/")[1].replace("jpeg", "jpg");
  const file = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.${ext}`;
  fs.writeFileSync(path.join(looksDir, file), Buffer.from(data, "base64"));
  return file;
}

export function answer(body) {
  const p = pending.get(body?.id);
  if (!p) return false;
  pending.delete(body.id);
  clearTimeout(p.timer);
  if (body.error) {
    p.reject(new Error(body.error));
    return true;
  }
  const images = (body.images || [])
    .filter((im) => typeof im?.data === "string" && /^image\/(jpeg|png|webp)$/.test(im.mime || ""))
    .slice(0, 6)
    .map((im) => {
      const ext = im.mime.split("/")[1].replace("jpeg", "jpg");
      const file = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.${ext}`;
      try {
        fs.writeFileSync(path.join(looksDir, file), Buffer.from(im.data, "base64"));
      } catch {}
      return { label: String(im.label || "view").slice(0, 80), data: im.data, mime: im.mime, file };
    });
  p.resolve({ images, info: String(body.info || "").slice(0, 6000) });
  return true;
}

export function lookFile(name) {
  if (!looksDir || !/^[a-z0-9]+\.(jpg|png|webp)$/.test(name)) return null;
  const f = path.join(looksDir, name);
  return fs.existsSync(f) ? f : null;
}

// Keep the folder from growing forever: drop pictures older than a week.
export function prune(maxAgeMs = 7 * 24 * 3600 * 1000) {
  if (!looksDir) return;
  const now = Date.now();
  for (const f of fs.readdirSync(looksDir)) {
    try {
      const st = fs.statSync(path.join(looksDir, f));
      if (now - st.mtimeMs > maxAgeMs) fs.unlinkSync(path.join(looksDir, f));
    } catch {}
  }
}
