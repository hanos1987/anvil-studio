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
import * as keys from "./keys.js";
import { workdirProblem, PM, MODELS, PM_BACKEND, FULL_ACCESS, PM_WORKDIR, PM_APPROVAL } from "./pm.js";
import { LeadHub } from "./leads.js";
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
// Private keys load first, so everything after sees them in its environment.
keys.setup({ broadcast });
// The main PM's memory comes first: the PM and the leads use it.
let pm = null;
memory.setup({ dir: path.join(dataDir, "memory"), broadcast, current: () => pm?.display || [] });
pm = new PM(ws, dataDir, assetDir, broadcast);
// One lead per project, each locked to it, with its own chat and memory.
const hub = new LeadHub({ ws, dataDir, assetDir, broadcast, pm });

// Scheduled check-ins: every PM_CHECKIN_MIN minutes (0 = off) the idle main PM
// looks over the leads, but only when a lead did something since the last one.
const CHECKIN_MIN = Number(process.env.PM_CHECKIN_MIN ?? 30);
const CHECKIN_PROMPT = "[Scheduled check-in, not a message from the person] Quickly look across the project leads (list_leads, read_lead_chat) for anything that looks stuck, stalled or off track since you last checked. If everything looks fine, say so in one short line; there's no need to message every lead just to confirm.";
let lastCheckin = Date.now();
if (CHECKIN_MIN > 0) {
  setInterval(() => {
    if (pm.busy || pm.queue.length || !hub.size()) return;
    if (!hub.activeSince(lastCheckin)) return; // nothing happened: save the usage
    lastCheckin = Date.now();
    pm.send(CHECKIN_PROMPT, null, { from: "checkin" }).catch(() => {});
  }, CHECKIN_MIN * 60000).unref();
}
// Git Keeper's check-in: every KEEPER_CHECKIN_MIN minutes (0 = off), when
// anything happened in Studio since its last check.
const KEEPER_CHECKIN_MIN = Number(process.env.KEEPER_CHECKIN_MIN ?? 30);
const KEEPER_PROMPT = "[Scheduled check-in, not a message from the person] Check every project's git status. Commit what has changed and passes its tests; report what fails. If nothing changed, say so in one short line.";
let lastKeeper = 0;
if (hub.keeper && KEEPER_CHECKIN_MIN > 0) {
  setInterval(() => {
    const k = hub.keeper;
    if (k.busy || k.queue.length || !hub.size()) return;
    if (lastKeeper && !hub.activeSince(lastKeeper)) return; // nothing new to commit
    lastKeeper = Date.now();
    k.send(KEEPER_PROMPT, null, { from: "checkin" }).catch(() => {});
  }, KEEPER_CHECKIN_MIN * 60000).unref();
}
// Which chat a request is for: "pm" (the main PM) or a project id.
function agentOf(id) {
  const a = hub.agent(id);
  if (!a) throw Object.assign(new Error("That project lead doesn't exist."), { status: 404 });
  return a;
}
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
    // Private keys: the browser can add, replace and delete them, and sees
    // names and last 4 characters, never a value.
    if (req.method === "GET" && p === "/api/keys") return send(res, 200, { keys: keys.list() });
    if (req.method === "POST" && (p === "/api/keys" || p === "/api/keys/delete" || p === "/api/keys/note")) {
      const { name, value, note } = await readJson(req);
      try {
        const n = p === "/api/keys/delete" ? keys.remove(name) : p === "/api/keys/note" ? (keys.setNote(name, note), keys.checkName(name)) : keys.set(name, value, note);
        return send(res, 200, { ok: true, name: n, keys: keys.list() });
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }
    if (req.method === "GET" && p === "/api/leads") return send(res, 200, { leads: hub.tabs() });
    // The Memory panel reads here (the main PM's, or ?agent=<project id> for a
    // lead's); its edits go through the memory_* commands.
    const agentQ = url.searchParams.get("agent") || "pm";
    if (req.method === "GET" && p === "/api/memory") return send(res, 200, { ...agentOf(agentQ).memory.overview(), agent: agentQ });
    if (req.method === "GET" && p === "/api/memory/read") {
      try {
        return send(res, 200, { ok: true, text: agentOf(agentQ).memory.read(url.searchParams.get("ref") || "") });
      } catch (err) {
        return send(res, 404, { ok: false, error: err.message });
      }
    }
    if (req.method === "GET" && p === "/api/memory/search") {
      try {
        return send(res, 200, { ok: true, hits: agentOf(agentQ).memory.search(url.searchParams.get("q") || "", 20) });
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }
    if (req.method === "GET" && p === "/api/board") return send(res, 200, hub.board());
    // The person can tick a step done, or clear a plan, from the board.
    if (req.method === "POST" && p === "/api/plan") {
      const { agent, step, status, clear } = await readJson(req);
      const a = agentOf(agent);
      a.planTouched = true; // it hears about this at its next turn
      if (clear) a.setPlan(null);
      else if (a.plan && Number.isInteger(step) && a.plan.steps[step]) {
        const steps = a.plan.steps.map((s, i) => (i === step ? { ...s, status: ["pending", "in_progress", "done", "blocked"].includes(status) ? status : "done" } : s));
        a.setPlan({ ...a.plan, steps });
      } else return send(res, 400, { error: "No such step." });
      return send(res, 200, { ok: true, plan: a.plan });
    }
    if (req.method === "POST" && p === "/api/timers/cancel") {
      const { id } = await readJson(req);
      return send(res, hub.timers.remove(String(id || "")) ? 200 : 404, { ok: true, timers: hub.timers.view() });
    }
    if (req.method === "GET" && p === "/api/usage") return send(res, 200, agentOf(agentQ).usageStats(Number(url.searchParams.get("last")) || 50));
    if (req.method === "GET" && p === "/api/chat") {
      const a = agentOf(agentQ);
      return send(res, 200, { agent: a.id, display: a.display, busy: a.busy, mode: a.modeInfo(), plan: a.plan });
    }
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
      res.write(`event: pm_status\ndata: ${JSON.stringify({ busy: pm.busy, text: pm.busy ? "Working…" : "", agent: "pm" })}\n\n`);
      res.write(`event: pm_mode\ndata: ${JSON.stringify({ ...pm.modeInfo(), agent: "pm" })}\n\n`);
      res.write(`event: leads\ndata: ${JSON.stringify({ leads: hub.tabs() })}\n\n`);
      res.write(`event: timers\ndata: ${JSON.stringify({ timers: hub.timers.view() })}\n\n`);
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
      const { name, input, agent } = await readJson(req);
      try {
        // agent: whose memory a memory_* command works on (the Memory panel).
        const result = await runAction({ ws, by: "you", assetDir, hub, memory: agentOf(agent).memory, agent: agentOf(agent) }, name, input || {});
        return send(res, 200, { ok: true, result });
      } catch (err) {
        return send(res, 400, { ok: false, error: err.message });
      }
    }

    if (req.method === "POST" && p === "/api/chat") {
      const { text, pointer, agent } = await readJson(req);
      if (!text?.trim()) return send(res, 400, { error: "Empty message" });
      const a = agentOf(agent);
      const queued = a.busy;
      a.send(text.trim(), pointer).catch((err) => console.error(err));
      return send(res, 202, { ok: true, queued });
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
      // Approval ids are unique, so look in every chat.
      if (![pm, ...hub.all()].some((a) => a.decide(String(id || ""), !!allow, { all: !!all }))) return send(res, 404, { error: "That request isn't waiting any more." });
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/pm/allow-all") {
      if (!FULL_ACCESS) return send(res, 400, { error: "Full access is off." });
      const { on, agent } = await readJson(req);
      const a = agentOf(agent);
      a.setAllowAll(!!on);
      return send(res, 200, a.modeInfo());
    }
    if (req.method === "POST" && p === "/api/chat/stop") {
      agentOf((await readJson(req)).agent).stop();
      return send(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/lead/model") {
      const { agent, model, effort } = await readJson(req);
      const a = agentOf(agent);
      if (!a.isLead && !a.keeper) return send(res, 400, { error: "The main PM's model is set in the workspace." });
      try {
        a.setModel({ model, effort });
        hub.changed();
        return send(res, 200, a.modeInfo());
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }
    // Take queued messages back out: one by id, or all of them.
    if (req.method === "POST" && p === "/api/chat/unqueue") {
      const { agent, id } = await readJson(req);
      return send(res, 200, { ok: true, removed: agentOf(agent).dropQueued(id ?? null) });
    }
    if (req.method === "POST" && p === "/api/chat/clear") {
      const a = agentOf((await readJson(req)).agent);
      if (a.busy) return send(res, 409, { error: `Stop the ${a.label} first.` });
      a.clear();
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
    if (!err.status) console.error(err);
    send(res, err.status || 500, { error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Anvil Studio is running at http://${HOST}:${PORT}${BASE}/`);
  if (FULL_ACCESS && workdirProblem()) console.warn(`WARNING: ${workdirProblem()}`);
  console.log(`Login: ${auth.enabled ? "password" : "off"} | Backend: ${backendConfigured() ? process.env.BACKEND_URL : "not set"} | PM: ${PM_BACKEND === "cli" ? (process.env.CLAUDE_CODE_OAUTH_TOKEN ? "Claude subscription" : "Claude subscription (no CLAUDE_CODE_OAUTH_TOKEN set)") : "Claude API key"}${FULL_ACCESS ? ` | FULL ACCESS to this computer, working folder ${PM_WORKDIR}, asks: ${PM_APPROVAL}` : ""}${airedraw.ENABLED ? ` | AI redraw: ComfyUI at ${airedraw.info().url}` : ""}`);
});
