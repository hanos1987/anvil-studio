// Anvil Studio web app. One process holds the workspace; every browser
// (desktop, phone) connects to it and stays in sync over server-sent events.
// Heavy jobs (Blender, later CAD) go to the backend agent on the backend machine.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Workspace } from "./workspace.js";
import { runAction, catalog } from "./registry.js";
import * as docmod from "./doc.js";
import * as viewer from "./viewer.js";
import * as imagedoc from "./imagedoc.js";
import * as airedraw from "./airedraw.js";
import * as memory from "./memory.js";
import { workdirProblem, PM, MODELS, PM_BACKEND, FULL_ACCESS, PM_WORKDIR, PM_APPROVAL } from "./pm.js";
import * as web from "./web.js";
import { makeAuth } from "./auth.js";
import { backendConfigured } from "./backend.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const publicDir = path.join(root, "public");
const dataDir = path.resolve(process.env.ANVIL_DATA || path.join(root, "data"));
const assetDir = path.join(dataDir, "assets");
fs.mkdirSync(assetDir, { recursive: true });

const PORT = Number(process.env.PORT || 4646);
// 127.0.0.1 by default: your web server (nginx or Caddy) proxies to it.
const HOST = process.env.HOST || "127.0.0.1";
// The path Studio lives under, like /studio. Empty means the site root.
const BASE = (process.env.BASE_PATH || "").replace(/\/+$/, "");
const threeDir = path.join(root, "node_modules", "three");
const auth = makeAuth({ dataDir, basePath: BASE });

const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

viewer.setup({ broadcast, clients: () => clients.size, dir: path.join(dataDir, "looks") });
viewer.prune();
imagedoc.setup({ broadcast, clients: () => clients.size, dir: path.join(dataDir, "images") });
const ws = new Workspace(dataDir);
const pm = new PM(ws, dataDir, assetDir, broadcast);
memory.setup({ dir: path.join(dataDir, "memory"), broadcast, current: () => pm.display });
let stateTimer = null;
ws.on("change", () => {
  // Coalesce bursts of changes into one push.
  clearTimeout(stateTimer);
  stateTimer = setTimeout(() => broadcast("state", ws.publicState()), 30);
});

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
};

function assetType(name) {
  const ext = path.extname(name).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].includes(ext)) return "image";
  if ([".mp4", ".webm", ".mov"].includes(ext)) return "video";
  if ([".mp3", ".wav", ".ogg", ".m4a"].includes(ext)) return "audio";
  if ([".glb", ".gltf", ".fbx", ".obj", ".stl", ".step", ".stp"].includes(ext)) return "model";
  return "other";
}

function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

// Streams a file, with byte ranges so audio and video can seek.
function serveFile(res, file, req) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, { error: "Not found" });
    const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
    const head = { "content-type": type, "cache-control": "no-store", "accept-ranges": "bytes" };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req?.headers?.range || "");
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
      let end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      if (start >= st.size || start > end) {
        res.writeHead(416, { ...head, "content-range": `bytes */${st.size}` });
        return res.end();
      }
      res.writeHead(206, { ...head, "content-range": `bytes ${start}-${end}/${st.size}`, "content-length": end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...head, "content-length": st.size });
    fs.createReadStream(file).pipe(res);
  });
}

function readBody(req, limit = 200 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("Too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req, 5 * 1024 * 1024);
  return buf.length ? JSON.parse(buf.toString("utf8")) : {};
}

function safeJoin(dir, rel) {
  const p = path.resolve(dir, "." + path.sep + rel);
  return p.startsWith(dir + path.sep) ? p : null;
}

// The preview page: the current HTML plus a small script for pointing,
// typing and dropping assets. The script is only in the preview, never in exports.
const previewScript = fs.readFileSync(path.join(publicDir, "preview-agent.js"), "utf8");
function previewHtml() {
  const html = ws.state.web.html;
  const inject = `<script data-anvil-agent>${previewScript}</script>`;
  return html.includes("</body>") ? html.replace(/<\/body>(?![\s\S]*<\/body>)/, `${inject}</body>`) : html + inject;
}


const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  let p = url.pathname;
  try {
    // Accept requests with or without the base path, so the proxy can pass it through or strip it.
    if (BASE && p === BASE) {
      res.writeHead(301, { location: BASE + "/" });
      return res.end();
    }
    if (BASE && p.startsWith(BASE + "/")) p = p.slice(BASE.length);
    if (req.method === "GET" && p === "/healthz") return send(res, 200, { ok: true });
    if (await auth.handle(req, res, p, readBody)) return;

    if (req.method === "GET" && (p === "/" || p === "/index.html")) return serveFile(res, path.join(publicDir, "index.html"), req);
    if (req.method === "GET" && p.startsWith("/static/")) {
      const f = safeJoin(publicDir, p.slice("/static/".length));
      return f ? serveFile(res, f, req) : send(res, 404, { error: "Not found" });
    }
    if (req.method === "GET" && p.startsWith("/vendor/three/")) {
      const f = safeJoin(threeDir, p.slice("/vendor/three/".length));
      return f ? serveFile(res, f, req) : send(res, 404, { error: "Not found" });
    }
    if (req.method === "GET" && p.startsWith("/assets/")) {
      const f = safeJoin(assetDir, decodeURIComponent(p.slice("/assets/".length)));
      return f ? serveFile(res, f, req) : send(res, 404, { error: "Not found" });
    }
    if (req.method === "GET" && p === "/preview") return send(res, 200, previewHtml(), "text/html; charset=utf-8");

    if (req.method === "GET" && p === "/api/state") return send(res, 200, ws.publicState());
    if (req.method === "GET" && p === "/api/actions") return send(res, 200, catalog());
    if (req.method === "GET" && p === "/api/models") return send(res, 200, MODELS);
    if (req.method === "GET" && p === "/api/info") return send(res, 200, { backend: backendConfigured(), auth: auth.enabled, pm: pm.modeInfo() });
    // The Memory panel reads here; its edits go through the memory_* commands.
    if (req.method === "GET" && p === "/api/memory") return send(res, 200, memory.overview());
    if (req.method === "GET" && p === "/api/memory/read") {
      try {
        return send(res, 200, { ok: true, text: memory.read(url.searchParams.get("ref") || "") });
      } catch (err) {
        return send(res, 404, { ok: false, error: err.message });
      }
    }
    if (req.method === "GET" && p === "/api/memory/search") {
      try {
        return send(res, 200, { ok: true, hits: memory.search(url.searchParams.get("q") || "", 20) });
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }
    if (req.method === "GET" && p === "/api/chat") return send(res, 200, { display: pm.display, busy: pm.busy });
    if (req.method === "GET" && p === "/api/source") return send(res, 200, web.stripIds(ws.state.web.html), "text/plain; charset=utf-8");
    if (req.method === "GET" && (p === "/api/doc/export.md" || p === "/api/doc/export.html")) {
      const md = p.endsWith(".md");
      const name = docmod.fileName(ws.state.doc, md ? "md" : "html");
      res.setHeader("content-disposition", `attachment; filename="${name}"`);
      return send(res, 200, md ? docmod.toMarkdown(ws.state.doc) : docmod.toHtmlFile(ws.state.doc), md ? "text/markdown; charset=utf-8" : "text/html; charset=utf-8");
    }
    if (req.method === "GET" && p === "/api/export") {
      res.setHeader("content-disposition", 'attachment; filename="index.html"');
      return send(res, 200, web.stripIds(ws.state.web.html), "text/html; charset=utf-8");
    }

    if (req.method === "GET" && p === "/api/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
      res.write(`event: state\ndata: ${JSON.stringify(ws.publicState())}\n\n`);
      res.write(`event: pm_status\ndata: ${JSON.stringify({ busy: pm.busy, text: pm.busy ? "Working…" : "" })}\n\n`);
      res.write(`event: pm_mode\ndata: ${JSON.stringify(pm.modeInfo())}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 25000);
      req.on("close", () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }

    // Every UI control goes through here, by name, same as the PM's tools.
    if (req.method === "POST" && p === "/api/action") {
      const { name, input } = await readJson(req);
      try {
        const result = await runAction({ ws, by: "you", assetDir }, name, input || {});
        return send(res, 200, { ok: true, result });
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }

    if (req.method === "POST" && p === "/api/chat") {
      const { text, pointer } = await readJson(req);
      if (!text?.trim()) return send(res, 400, { error: "Empty message" });
      if (pm.busy) return send(res, 409, { error: "The PM is still working on the last message." });
      pm.send(text.trim(), pointer).catch((err) => console.error(err));
      return send(res, 202, { ok: true });
    }
    // The viewport's answer to a viewport_look request (a rendered picture).
    if (req.method === "POST" && p === "/api/capture") {
      const buf = await readBody(req, 40 * 1024 * 1024);
      const body = buf.length ? JSON.parse(buf.toString("utf8")) : {};
      return send(res, viewer.answer(body) ? 200 : 404, { ok: true });
    }
    // Image mode: layer pixels (immutable, named by hash), the tab's answers, and its own edits.
    if (req.method === "GET" && p.startsWith("/api/img/")) {
      const f = imagedoc.filePath(p.slice("/api/img/".length));
      if (!f) return send(res, 404, { error: "Not found" });
      res.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=31536000, immutable" });
      return fs.createReadStream(f).pipe(res);
    }
    if (req.method === "POST" && p === "/api/image/answer") {
      const buf = await readBody(req, 400 * 1024 * 1024);
      const body = buf.length ? JSON.parse(buf.toString("utf8")) : {};
      return send(res, imagedoc.answer(body) ? 200 : 404, { ok: true });
    }
    if (req.method === "POST" && p === "/api/image/commit") {
      const buf = await readBody(req, 400 * 1024 * 1024);
      const { label, doc, files, mode, base } = JSON.parse(buf.toString("utf8") || "{}");
      try {
        // The tab made this edit on its own copy. If the picture changed here
        // since (the PM edited it), say so, and the tab redoes it on the new one.
        if (base !== undefined && JSON.stringify(base) !== JSON.stringify(ws.state.image ?? null)) return send(res, 409, { ok: false, error: "The picture changed meanwhile.", image: ws.state.image ?? null, rev: ws.state.rev });
        const clean = imagedoc.resolveDoc(doc, files || {});
        ws.mutate(String(label || "Edit image").slice(0, 120), "you", (st) => {
          st.image = clean;
          return "ok";
        });
        if (mode && ws.state.mode !== "image") ws.setView((st) => (st.mode = "image"));
        return send(res, 200, { ok: true, image: ws.state.image, rev: ws.state.rev });
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }
    if (req.method === "GET" && p.startsWith("/api/look/")) {
      const f = viewer.lookFile(p.slice("/api/look/".length));
      if (!f) return send(res, 404, { error: "Not found" });
      res.writeHead(200, { "content-type": f.endsWith(".png") ? "image/png" : f.endsWith(".webp") ? "image/webp" : "image/jpeg", "cache-control": "private, max-age=86400" });
      return fs.createReadStream(f).pipe(res);
    }
    if (req.method === "POST" && p === "/api/chat/approve") {
      const { id, allow, all } = await readJson(req);
      if (!pm.decide(String(id || ""), !!allow, { all: !!all })) return send(res, 404, { error: "That request isn't waiting any more." });
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/pm/allow-all") {
      if (!FULL_ACCESS) return send(res, 400, { error: "Full access is off." });
      const { on } = await readJson(req);
      pm.setAllowAll(!!on);
      return send(res, 200, pm.modeInfo());
    }
    if (req.method === "POST" && p === "/api/chat/stop") {
      pm.stop();
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/chat/clear") {
      if (pm.busy) return send(res, 409, { error: "Stop the PM first." });
      pm.clear();
      return send(res, 200, { ok: true });
    }

    if (req.method === "POST" && p === "/api/upload") {
      const raw = url.searchParams.get("name") || "file";
      const name = path.basename(raw).replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "file";
      const buf = await readBody(req);
      const stamp = Date.now().toString(36);
      const fileName = `${stamp}-${name}`;
      fs.writeFileSync(path.join(assetDir, fileName), buf);
      const out = await runAction({ ws, by: "you", assetDir }, "asset_add_url", { url: `assets/${encodeURIComponent(fileName)}`, name, type: assetType(name) });
      return send(res, 200, { ok: true, result: out });
    }

    send(res, 404, { error: "Not found" });
  } catch (err) {
    console.error(err);
    send(res, 500, { error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Anvil Studio is running at http://${HOST}:${PORT}${BASE}/`);
  if (FULL_ACCESS && workdirProblem()) console.warn(`WARNING: ${workdirProblem()}`);
  console.log(`Login: ${auth.enabled ? "password" : "off"} | Backend: ${backendConfigured() ? process.env.BACKEND_URL : "not set"} | PM: ${PM_BACKEND === "cli" ? (process.env.CLAUDE_CODE_OAUTH_TOKEN ? "Claude subscription" : "Claude subscription (no CLAUDE_CODE_OAUTH_TOKEN set)") : "Claude API key"}${FULL_ACCESS ? ` | FULL ACCESS to this computer, working folder ${PM_WORKDIR}, asks: ${PM_APPROVAL}` : ""}${airedraw.ENABLED ? ` | AI redraw: ComfyUI at ${airedraw.info().url}` : ""}`);
});
