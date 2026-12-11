// Anvil Studio backend agent. Runs on the machine with Blender and does the heavy work the
// web app can't do in a browser: Blender headless now, CAD later.
// No dependencies. Only listens on the address you give it (127.0.0.1, or a private-network IP),
// and every request needs the shared token.
//
//   AGENT_TOKEN=...        required, same value as BACKEND_TOKEN on the Studio server
//   HOST=127.0.0.1         address to listen on; keep it private (default 127.0.0.1)
//   PORT=4747
//   BLENDER_PATH=...       path to blender(.exe) if it isn't on PATH
//   ALLOW_SCRIPTS=1        let the PM run Blender Python scripts (off by default)
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = process.env.AGENT_TOKEN || "";
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 4747);
const BLENDER = process.env.BLENDER_PATH || defaultBlender();
const ALLOW_SCRIPTS = process.env.ALLOW_SCRIPTS === "1";
const JOB_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_BODY = 400 * 1024 * 1024;

if (TOKEN.length < 16) {
  console.error("Set AGENT_TOKEN to a long random value (the same one as BACKEND_TOKEN on the Studio server).");
  process.exit(1);
}

function defaultBlender() {
  if (process.platform === "win32") {
    const base = "C:\\Program Files\\Blender Foundation";
    try {
      const dirs = fs.readdirSync(base).filter((d) => d.startsWith("Blender")).sort().reverse();
      for (const d of dirs) {
        const exe = path.join(base, d, "blender.exe");
        if (fs.existsSync(exe)) return exe;
      }
    } catch {}
    return "blender.exe";
  }
  if (process.platform === "darwin" && fs.existsSync("/Applications/Blender.app/Contents/MacOS/Blender")) return "/Applications/Blender.app/Contents/MacOS/Blender";
  return "blender";
}

function tokenOk(req) {
  const got = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const a = crypto.createHash("sha256").update(got).digest();
  const b = crypto.createHash("sha256").update(TOKEN).digest();
  return crypto.timingSafeEqual(a, b);
}

function send(res, code, body) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((ok, fail) => {
    const parts = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        fail(new Error("Too big."));
        req.destroy();
      } else parts.push(c);
    });
    req.on("end", () => {
      try {
        ok(JSON.parse(Buffer.concat(parts).toString("utf8") || "{}"));
      } catch {
        fail(new Error("Body isn't JSON."));
      }
    });
    req.on("error", fail);
  });
}

function run(cmd, args, timeoutMs = JOB_TIMEOUT_MS) {
  return new Promise((ok) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let out = "";
    const add = (d) => {
      out += d;
      if (out.length > 2_000_000) out = out.slice(-1_000_000);
    };
    p.stdout.on("data", add);
    p.stderr.on("data", add);
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (err) => {
      clearTimeout(t);
      ok({ code: -1, out: String(err.message) });
    });
    p.on("close", (code) => {
      clearTimeout(t);
      ok({ code, out });
    });
  });
}

const tail = (s, n = 4000) => (s.length > n ? "…" + s.slice(-n) : s);
const safeName = (n) => (path.basename(String(n || "model")).replace(/[^\w.\-]+/g, "_").slice(0, 120) || "model");

// One Blender job at a time; the GPU and RAM are shared.
let busy = false;
async function job(fn) {
  if (busy) throw Object.assign(new Error("The backend is busy with another job. Try again in a moment."), { code: 429 });
  busy = true;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "anvil-job-"));
  try {
    return await fn(dir);
  } finally {
    busy = false;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function blenderVersion() {
  const r = await run(BLENDER, ["--version"], 30000);
  const m = r.out.match(/Blender\s+([\d.]+)/);
  return r.code === 0 && m ? m[1] : null;
}

function gpus() {
  return new Promise((ok) =>
    execFile("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader"], { timeout: 5000, windowsHide: true }, (err, out) =>
      ok(err ? [] : out.trim().split("\n").filter(Boolean)),
    ),
  );
}

function blenderArgs(script, extra) {
  return ["--background", "--factory-startup", "--python-exit-code", "1", "--python", path.join(HERE, "blender", script), "--", ...extra];
}

const routes = {
  "GET /health": async () => ({
    ok: true,
    blender: { path: BLENDER, version: await blenderVersion() },
    gpus: await gpus(),
    allowScripts: ALLOW_SCRIPTS,
    busy,
    platform: `${os.platform()} ${os.release()}`,
  }),

  "POST /blender/convert": async (body) =>
    job(async (dir) => {
      if (!body.data) throw new Error("No file data.");
      const name = safeName(body.name);
      const input = path.join(dir, name);
      const output = path.join(dir, "out.glb");
      fs.writeFileSync(input, Buffer.from(body.data, "base64"));
      const r = await run(BLENDER, blenderArgs("convert.py", [input, output]));
      if (r.code !== 0 || !fs.existsSync(output)) throw new Error(`Blender couldn't convert ${name}.\n${tail(r.out)}`);
      return { ok: true, data: fs.readFileSync(output).toString("base64"), log: tail(r.out, 1500) };
    }),

  "POST /blender/script": async (body) => {
    if (!ALLOW_SCRIPTS) throw new Error("Scripts are turned off on this PC. Start the agent with ALLOW_SCRIPTS=1 to allow them.");
    return job(async (dir) => {
      if (typeof body.script !== "string" || !body.script.trim()) throw new Error("No script.");
      const user = path.join(dir, "user_script.py");
      const output = path.join(dir, "out.glb");
      fs.writeFileSync(user, body.script);
      let input = "";
      if (body.data) {
        input = path.join(dir, safeName(body.name));
        fs.writeFileSync(input, Buffer.from(body.data, "base64"));
      }
      const r = await run(BLENDER, blenderArgs("run_script.py", [user, input, output]));
      if (r.code !== 0) throw new Error(`The script failed.\n${tail(r.out)}`);
      const stdout = (r.out.split("=== ANVIL STDOUT ===")[1] || "").split("=== ANVIL END ===")[0].trim();
      return { ok: true, stdout: tail(stdout, 8000), ...(fs.existsSync(output) ? { data: fs.readFileSync(output).toString("base64") } : {}) };
    });
  },
};

http
  .createServer(async (req, res) => {
    const key = `${req.method} ${req.url.split("?")[0]}`;
    if (!tokenOk(req)) return send(res, 401, { ok: false, error: "Wrong or missing token." });
    const handler = routes[key];
    if (!handler) return send(res, 404, { ok: false, error: "No such route." });
    try {
      const body = req.method === "POST" ? await readJson(req) : {};
      send(res, 200, await handler(body));
    } catch (err) {
      send(res, err.code === 429 ? 429 : 400, { ok: false, error: err.message });
    }
  })
  .listen(PORT, HOST, () => {
    console.log(`Anvil backend agent on http://${HOST}:${PORT}`);
    console.log(`Blender: ${BLENDER}${ALLOW_SCRIPTS ? " · scripts allowed" : " · scripts off"}`);
  });
