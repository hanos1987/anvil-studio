// Projects: bring an existing project into Studio, from a folder on this
// computer or a git repository. Media (images, video, audio, 3D models) is
// copied into the media pane; text files stay where they are and the PM reads
// them with project_read_file, then pulls docs into the document and HTML
// pages into Web mode.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";

const MEDIA = {
  image: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"],
  video: [".mp4", ".webm", ".mov"],
  audio: [".mp3", ".wav", ".ogg", ".m4a", ".flac"],
  model: [".glb", ".gltf", ".fbx", ".obj", ".stl", ".step", ".stp", ".ply", ".dae", ".blend"],
};
const DOCS = [".md", ".markdown", ".txt"];
const PAGES = [".html", ".htm"];
const SKIP_DIRS = new Set(["node_modules", ".git", "__pycache__", ".venv", "venv", ".next", ".cache", "target", ".idea", ".vscode"]);
// Never read or copy these, wherever they are.
const SECRET = /(^\.env($|\.)|\.pem$|\.key$|\.p12$|\.pfx$|^id_(rsa|ed25519|ecdsa|dsa)|credential|secret|\.kdbx$|^\.npmrc$|^\.netrc$|^\.pypirc$)/i;
const BLOCKED_ROOTS = ["/proc", "/sys", "/dev", "/boot", "/etc", "/run", "/var/lib/anvil-studio/claude"];

const MAX_WALK = 20000; // files looked at per import
const MAX_MEDIA = 300; // files copied per import
const MAX_MEDIA_BYTES = 200 * 1024 * 1024; // per file
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // per import
const MAX_READ = 100 * 1024;

export function mediaType(name) {
  const ext = path.extname(name).toLowerCase();
  for (const [type, exts] of Object.entries(MEDIA)) if (exts.includes(ext)) return type;
  return null;
}
function kindOf(rel) {
  const ext = path.extname(rel).toLowerCase();
  if (mediaType(rel)) return mediaType(rel);
  if (DOCS.includes(ext)) return "doc";
  if (PAGES.includes(ext)) return "page";
  return "file";
}

export function isSecret(rel) {
  return rel.split(/[\\/]/).some((part) => SECRET.test(part));
}

export function checkRoot(dir) {
  const abs = path.resolve(dir);
  for (const b of BLOCKED_ROOTS) if (abs === b || abs.startsWith(b + "/")) throw new Error(`Studio doesn't import from ${b}.`);
  if (abs === "/") throw new Error("Pick a project folder, not the whole disk.");
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new Error(`There's no folder at ${abs}, or Studio can't read it. Studio runs as the ${os.userInfo().username} user.`);
  }
  if (!st.isDirectory()) throw new Error(`${abs} is a file, not a folder.`);
  return abs;
}

// Every file under root, skipping dependency folders, hidden files and secrets.
export function walk(root, limit = MAX_WALK) {
  const out = [];
  const stack = [""];
  let truncated = false;
  while (stack.length) {
    const rel = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) stack.push(r);
      else if (e.isFile() && !isSecret(r)) {
        if (out.length >= limit) {
          truncated = true;
          break;
        }
        let size = 0;
        try {
          size = fs.statSync(path.join(root, r)).size;
        } catch {}
        out.push({ rel: r, size, kind: kindOf(r) });
      }
    }
    if (truncated) break;
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files: out, truncated };
}

export function searchRoots(extra = []) {
  const roots = [...extra, os.homedir(), "/root", "/home", "/opt", "/srv", "/var/www", "/mnt", "/media", "/data"];
  return [...new Set(roots.filter(Boolean).map((r) => path.resolve(r)))].filter((r) => {
    try {
      return fs.statSync(r).isDirectory();
    } catch {
      return false;
    }
  });
}

// Folders whose name contains the query, a few levels down from the usual places.
export function find(query, roots, depth = 5) {
  const q = String(query).toLowerCase().replace(/[\s_-]+/g, "");
  const hits = [];
  let seen = 0;
  for (const root of roots) {
    const queue = [[root, 0]];
    while (queue.length && seen < 60000 && hits.length < 40) {
      const [dir, d] = queue.shift();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
        seen++;
        const full = path.join(dir, e.name);
        if (e.name.toLowerCase().replace(/[\s_-]+/g, "").includes(q)) hits.push(full);
        if (d + 1 < depth) queue.push([full, d + 1]);
      }
    }
  }
  return [...new Set(hits)];
}

const GIT_URL = /^(https:\/\/[^\s'"`;|&$<>]+|git@[\w.-]+:[\w./~-]+)$/;

function git(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout: 5 * 60 * 1000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().split("\n").slice(-4).join("\n")));
      else resolve(stdout);
    });
  });
}

// Clone (or update) a repository into Studio's data folder.
export async function cloneRepo(url, projectsDir, name) {
  if (!GIT_URL.test(url)) throw new Error("Give a git address that starts with https:// or git@.");
  const safe = (name || url.replace(/\.git$/, "").split(/[/:]/).pop() || "repo").replace(/[^\w.-]+/g, "_").slice(0, 60);
  fs.mkdirSync(projectsDir, { recursive: true });
  const dest = path.join(projectsDir, safe);
  if (fs.existsSync(path.join(dest, ".git"))) {
    await git(["-C", dest, "pull", "--ff-only"], projectsDir);
    return { dir: dest, updated: true };
  }
  await git(["clone", "--depth", "1", "--", url, dest], projectsDir);
  return { dir: dest, updated: false };
}

export function resolveInside(root, rel) {
  const abs = path.resolve(root, String(rel || "").replace(/^\/+/, ""));
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error("That path is outside the project.");
  const r = path.relative(root, abs);
  if (r.split(path.sep).some((p) => p.startsWith(".") && p !== "." && p !== "..") || isSecret(r)) throw new Error("Studio doesn't read hidden or secret files.");
  return abs;
}

export function readText(root, rel, offset = 0) {
  const abs = resolveInside(root, rel);
  const buf = fs.readFileSync(abs);
  if (buf.subarray(0, 8000).includes(0)) throw new Error(`${rel} is a binary file.`);
  const text = buf.toString("utf8");
  const part = text.slice(offset, offset + MAX_READ);
  const more = offset + MAX_READ < text.length ? `\n\n[... ${text.length - offset - MAX_READ} more characters; read on with offset ${offset + MAX_READ}]` : "";
  return part + more;
}

// Copy media files into the asset folder. Returns [{rel, name, type, file}].
export function copyMedia(root, files, assetDir, { only } = {}) {
  const picked = [];
  let total = 0;
  let skipped = 0;
  for (const f of files) {
    const type = mediaType(f.rel);
    if (!type) continue;
    if (only && !only.some((o) => f.rel === o || f.rel.startsWith(o.replace(/\/?$/, "/")))) continue;
    if (picked.length >= MAX_MEDIA || f.size > MAX_MEDIA_BYTES || total + f.size > MAX_TOTAL_BYTES) {
      skipped++;
      continue;
    }
    const base = path.basename(f.rel).replace(/[^\w.\- ]+/g, "_").slice(0, 100);
    const file = `${Date.now().toString(36)}${picked.length.toString(36)}-${base}`;
    fs.copyFileSync(path.join(root, f.rel), path.join(assetDir, file));
    total += f.size;
    picked.push({ rel: f.rel, name: base, type, file });
  }
  return { picked, skipped, bytes: total };
}

export function summary(files) {
  const by = {};
  for (const f of files) by[f.kind] = (by[f.kind] || 0) + 1;
  return by;
}

// Point a page's or doc's relative links at the copied assets.
export function relink(html, fromRel, media) {
  const dir = path.posix.dirname(fromRel);
  return html.replace(/(\s(?:src|href|poster)\s*=\s*)(["'])([^"']+)\2/gi, (m, pre, q, url) => {
    if (/^([a-z][a-z0-9+.-]*:|\/\/|#|data:)/i.test(url)) return m;
    const clean = url.split(/[?#]/)[0];
    const rel = path.posix.normalize(path.posix.join(dir === "." ? "" : dir, decodeURIComponent(clean))).replace(/^\.\//, "");
    const hit = media[rel];
    return hit ? `${pre}${q}${hit}${q}` : m;
  });
}

// Inline local stylesheets so an imported page keeps its look.
export function inlineCss(html, root, fromRel) {
  const dir = path.posix.dirname(fromRel);
  return html.replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, (tag) => {
    const href = tag.match(/href=["']([^"']+)["']/i)?.[1];
    if (!href || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return tag;
    try {
      const css = readText(root, path.posix.join(dir === "." ? "" : dir, href.split(/[?#]/)[0]));
      return `<style>\n${css.replace(/<\/style/gi, "<\\/style")}\n</style>`;
    } catch {
      return tag;
    }
  });
}
