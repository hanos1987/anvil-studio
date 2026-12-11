// Password login for the hosted web app. One password (STUDIO_PASSWORD), a
// signed session cookie, and a cap on wrong tries. Set STUDIO_AUTH=off only
// when something in front of Studio already does the login.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DAY = 24 * 60 * 60 * 1000;
const SESSION_DAYS = 30;
const COOKIE = "studio_session";

export function makeAuth({ dataDir, basePath }) {
  const off = (process.env.STUDIO_AUTH || "").toLowerCase() === "off";
  const password = process.env.STUDIO_PASSWORD || "";
  if (!off && !password) {
    console.error("Set STUDIO_PASSWORD (or STUDIO_AUTH=off if your proxy already handles login).");
    process.exit(1);
  }
  if (!off && (password.startsWith("change-me") || password.length < 12)) {
    console.error("STUDIO_PASSWORD is the example value or shorter than 12 characters. Pick a long, unique password.");
    process.exit(1);
  }
  const secretFile = path.join(dataDir, "session-secret");
  let secret = process.env.SESSION_SECRET;
  if (!secret) {
    try {
      secret = fs.readFileSync(secretFile, "utf8").trim();
    } catch {
      secret = crypto.randomBytes(32).toString("hex");
      fs.writeFileSync(secretFile, secret, { mode: 0o600 });
    }
  }
  const sign = (v) => crypto.createHmac("sha256", secret).update(v).digest("base64url");
  const tries = new Map(); // ip -> [timestamps]

  function readCookie(req) {
    const raw = (req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
    return raw ? decodeURIComponent(raw.slice(COOKIE.length + 1)) : "";
  }

  function valid(req) {
    if (off) return true;
    const [exp, nonce, sig] = readCookie(req).split(".");
    if (!exp || !nonce || !sig) return false;
    const want = sign(`${exp}.${nonce}`);
    if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return false;
    return Number(exp) > Date.now();
  }

  function ipOf(req) {
    return req.headers["cf-connecting-ip"] || (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "?";
  }

  function tooMany(ip) {
    const now = Date.now();
    const list = (tries.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
    tries.set(ip, list);
    return list.length >= 10;
  }

  function passwordOk(given) {
    const a = crypto.createHash("sha256").update(String(given)).digest();
    const b = crypto.createHash("sha256").update(password).digest();
    return crypto.timingSafeEqual(a, b);
  }

  function cookieHeader(req, value, maxAgeSec) {
    const secure = req.headers["x-forwarded-proto"] === "https" || req.headers["cf-visitor"]?.includes("https") ? "; Secure" : "";
    return `${COOKIE}=${value}; Path=${basePath || "/"}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
  }

  function loginPage(error = "") {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Anvil Studio</title>
<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#141416;color:#e9e9ee;font-family:system-ui,sans-serif}
form{background:#1c1c20;border:1px solid #2f2f36;border-radius:14px;padding:28px;width:300px;display:flex;flex-direction:column;gap:12px}
input{background:#232328;border:1px solid #2f2f36;border-radius:8px;padding:10px;color:inherit;font:inherit}
button{background:#ff7a1a;border:0;border-radius:8px;padding:10px;font-weight:700;cursor:pointer}.err{color:#ffb0b0;font-size:13px}</style></head>
<body><form method="post" action="login"><strong><span style="color:#ff7a1a">▲</span> Anvil Studio</strong>
<input type="password" name="password" placeholder="Password" autofocus autocomplete="current-password">
${error ? `<div class="err">${error}</div>` : ""}<button>Sign in</button></form></body></html>`;
  }

  // Returns true when it answered the request itself.
  async function handle(req, res, p, readBody) {
    if (off) return false;
    if (p === "/login" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(loginPage());
      return true;
    }
    if (p === "/login" && req.method === "POST") {
      const ip = ipOf(req);
      if (tooMany(ip)) {
        res.writeHead(429, { "content-type": "text/html; charset=utf-8" });
        res.end(loginPage("Too many tries. Wait 10 minutes."));
        return true;
      }
      const form = new URLSearchParams((await readBody(req, 10000)).toString("utf8"));
      if (!passwordOk(form.get("password") || "")) {
        tries.get(ip).push(Date.now());
        res.writeHead(401, { "content-type": "text/html; charset=utf-8" });
        res.end(loginPage("Wrong password."));
        return true;
      }
      const exp = Date.now() + SESSION_DAYS * DAY;
      const nonce = crypto.randomBytes(12).toString("base64url");
      res.writeHead(303, { location: "./", "set-cookie": cookieHeader(req, `${exp}.${nonce}.${sign(`${exp}.${nonce}`)}`, SESSION_DAYS * 86400) });
      res.end();
      return true;
    }
    if (p === "/logout" && req.method === "POST") {
      res.writeHead(303, { location: "login", "set-cookie": cookieHeader(req, "", 0) });
      res.end();
      return true;
    }
    if (valid(req)) return false;
    if (p.startsWith("/api/") || p.startsWith("/assets/") || p === "/preview") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Signed out. Reload the page to sign in." }));
    } else {
      res.writeHead(303, { location: `${basePath}/login` });
      res.end();
    }
    return true;
  }

  return { handle, enabled: !off };
}
