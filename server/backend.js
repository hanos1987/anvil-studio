// Talks to the Anvil backend agent on the backend machine (Blender now, CAD later)
// over a private network. Set BACKEND_URL (like http://127.0.0.1:4747) and BACKEND_TOKEN.
import fs from "node:fs";
import path from "node:path";

const URL_ = (process.env.BACKEND_URL || "").replace(/\/+$/, "");
const TOKEN = process.env.BACKEND_TOKEN || "";

export const backendConfigured = () => Boolean(URL_ && TOKEN);

async function call(route, { method = "GET", json, timeoutMs = 15000 } = {}) {
  if (!backendConfigured()) throw new Error("No backend set up. Set BACKEND_URL and BACKEND_TOKEN on the Studio server, then restart it.");
  let res;
  try {
    res = await fetch(URL_ + route, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, ...(json ? { "content-type": "application/json" } : {}) },
      body: json ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`Can't reach the backend at ${URL_} (${err.name === "TimeoutError" ? "timed out" : err.message}). Is the backend machine on and the agent running?`);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) throw new Error(body.error || `Backend answered ${res.status}.`);
  return body;
}

export const status = () => call("/health");

// Read an asset's bytes: an uploaded file, or a linked https file.
export async function assetBytes(asset, assetDir) {
  if (asset.url.startsWith("assets/")) {
    const file = path.join(assetDir, decodeURIComponent(asset.url.slice("assets/".length)));
    return fs.readFileSync(file);
  }
  const r = await fetch(asset.url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`Couldn't download ${asset.name} (${r.status}).`);
  return Buffer.from(await r.arrayBuffer());
}

export async function convert(name, bytes) {
  return call("/blender/convert", { method: "POST", json: { name, data: bytes.toString("base64") }, timeoutMs: 11 * 60 * 1000 });
}

export async function runScript(script, input) {
  return call("/blender/script", {
    method: "POST",
    json: { script, ...(input ? { name: input.name, data: input.bytes.toString("base64") } : {}) },
    timeoutMs: 11 * 60 * 1000,
  });
}
