// Optional AI redraw for Image mode: turns a rough sketch into a finished
// picture with a local ComfyUI (ControlNet scribble) on the person's own GPU.
// No API keys and nothing leaves the computer. Off unless IMAGE_AI=comfyui.
//
// The workflow is ComfyUI's "API format" JSON with placeholders in string
// fields: {{IMAGE}} {{PROMPT}} {{NEGATIVE}} {{SEED}} {{STEPS}} {{STRENGTH}}
// {{WIDTH}} {{HEIGHT}} {{CHECKPOINT}} {{CONTROLNET}}. A field that is only a
// placeholder for a number gets the number. deploy/comfyui-scribble-sd15.json
// is the default.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ENABLED = /^comfyui$/i.test(process.env.IMAGE_AI || "");
const URL_ = (process.env.COMFYUI_URL || "http://127.0.0.1:8188").replace(/\/+$/, "");
const WORKFLOW = process.env.COMFYUI_WORKFLOW || path.join(here, "..", "deploy", "comfyui-scribble-sd15.json");
const CHECKPOINT = process.env.COMFYUI_CHECKPOINT || "v1-5-pruned-emaonly.safetensors";
const CONTROLNET = process.env.COMFYUI_CONTROLNET || "control_v11p_sd15_scribble.pth";

export const SETUP_HELP = `AI redraw is off. It needs ComfyUI running on this computer with a Stable Diffusion checkpoint and a ControlNet scribble model, then IMAGE_AI=comfyui in /etc/anvil-studio.env and a Studio restart (see the README, "AI redraw"). Until then, redraw sketches yourself with image_draw.`;

export function info() {
  return { enabled: ENABLED, url: URL_, workflow: WORKFLOW, checkpoint: CHECKPOINT, controlnet: CONTROLNET };
}

async function call(p, opts = {}, ms = 30000) {
  let r;
  try {
    r = await fetch(URL_ + p, { ...opts, signal: AbortSignal.timeout(ms) });
  } catch (e) {
    throw new Error(`ComfyUI isn't answering at ${URL_} (${e.cause?.code || e.message}). Is it running?`);
  }
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    throw new Error(`ComfyUI said ${r.status} for ${p}: ${body.slice(0, 600)}`);
  }
  return r;
}

function fill(node, vars) {
  if (typeof node === "string") {
    const whole = node.match(/^\{\{(\w+)\}\}$/);
    if (whole && whole[1] in vars) return vars[whole[1]];
    return node.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  }
  if (Array.isArray(node)) return node.map((n) => fill(n, vars));
  if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fill(v, vars)]));
  return node;
}

// sketch: PNG bytes (dark lines on white). Returns PNG/JPEG bytes of the result.
export async function redraw({ sketch, width, height, prompt, negative, seed, steps, strength, onStatus }) {
  if (!ENABLED) throw new Error(SETUP_HELP);
  let tpl;
  try {
    tpl = JSON.parse(fs.readFileSync(WORKFLOW, "utf8"));
  } catch (e) {
    throw new Error(`Couldn't read the ComfyUI workflow ${WORKFLOW}: ${e.message}`);
  }
  const form = new FormData();
  form.append("image", new Blob([sketch], { type: "image/png" }), `anvil-sketch-${Date.now().toString(36)}.png`);
  form.append("overwrite", "true");
  const up = await (await call("/upload/image", { method: "POST", body: form })).json();
  const imageName = up.subfolder ? `${up.subfolder}/${up.name}` : up.name;
  const vars = {
    IMAGE: imageName,
    PROMPT: prompt,
    NEGATIVE: negative || "blurry, messy, sketchy lines, low quality, deformed, text, watermark",
    SEED: Number.isFinite(seed) ? Math.floor(seed) : Math.floor(Math.random() * 2 ** 31),
    STEPS: Math.max(4, Math.min(80, Math.round(steps || 25))),
    STRENGTH: Math.max(0, Math.min(2, strength ?? 0.9)),
    WIDTH: width,
    HEIGHT: height,
    CHECKPOINT,
    CONTROLNET,
  };
  const graph = fill(tpl, vars);
  const queued = await (await call("/prompt", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: graph, client_id: "anvil-studio" }) })).json();
  if (queued.node_errors && Object.keys(queued.node_errors).length) throw new Error(`ComfyUI didn't accept the workflow: ${JSON.stringify(queued.node_errors).slice(0, 800)}`);
  const id = queued.prompt_id;
  const started = Date.now();
  for (;;) {
    if (Date.now() - started > 10 * 60 * 1000) throw new Error("ComfyUI took more than 10 minutes. It may still finish in its own window.");
    await new Promise((r) => setTimeout(r, 1500));
    const h = await (await call(`/history/${id}`)).json();
    const job = h[id];
    if (!job) {
      onStatus?.(`Waiting for ComfyUI (${Math.round((Date.now() - started) / 1000)}s)…`);
      continue;
    }
    if (job.status?.status_str === "error") {
      const msg = (job.status.messages || []).find((m) => m[0] === "execution_error")?.[1];
      throw new Error(`ComfyUI failed: ${msg ? `${msg.node_type}: ${msg.exception_message}` : "see its window"}`);
    }
    const out = Object.values(job.outputs || {}).flatMap((o) => o.images || []).find((im) => im.type === "output") || Object.values(job.outputs || {}).flatMap((o) => o.images || [])[0];
    if (!out) continue;
    const q = new URLSearchParams({ filename: out.filename, subfolder: out.subfolder || "", type: out.type || "output" });
    const r = await call(`/view?${q}`, {}, 60000);
    return { buf: Buffer.from(await r.arrayBuffer()), seed: vars.SEED, file: out.filename };
  }
}
