// Keeps a project lead's computer tools inside its project. File tools must
// name paths in the project folder (or the media folder); Bash commands that
// name paths outside it are turned down. This is a guard on what a lead asks
// for, not a sandbox: a command can still reach outside in ways no check sees,
// which is why the lead's prompt also tells it to stay put.
import path from "node:path";

// Places any command may name: programs, libraries and scratch space.
const SYSTEM_OK = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/tmp", "/var/tmp", "/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin", "/dev/tty", "/dev/zero", "/dev/urandom", "/dev/random", "/dev/fd", "/proc/self"];

const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

// Whether an absolute path is one the lead may touch.
function allowed(abs, { root, allow = [], deny = [], system = false }) {
  const p = path.resolve(abs);
  if (allow.some((d) => inside(p, path.resolve(d)))) return true;
  if (system && SYSTEM_OK.some((d) => inside(p, d))) return true;
  const r = path.resolve(root);
  if (!inside(p, r)) return false;
  // Studio's own data (other leads' memory, the main PM's) stays out, even when
  // the project folder holds it. A deny folder that holds the project doesn't count.
  return !deny.some((d) => {
    const dd = path.resolve(d);
    return inside(p, dd) && !inside(r, dd);
  });
}

function msg(what, root) {
  return `That reaches outside this project (${what}). As a project lead you can only work in ${root} and the media folder. Use a path inside the project, or ask the main PM with report_to_pm if you need something outside it.`;
}

// Returns why a call is outside the project, or null when it's fine.
export function scopeProblem(tool, input = {}, opts) {
  const { root } = opts;
  const check = (p, system = false) => {
    if (typeof p !== "string" || !p) return null;
    if (/^~|\$\{?HOME\b/.test(p)) return msg(p, root);
    const abs = path.isAbsolute(p) ? p : path.resolve(root, p);
    return allowed(abs, { ...opts, system }) ? null : msg(p, root);
  };
  if (tool === "Read" || tool === "Write" || tool === "Edit") return check(input.file_path);
  if (tool === "NotebookEdit") return check(input.notebook_path);
  if (tool === "Glob" || tool === "Grep") return check(input.path) || (tool === "Glob" && path.isAbsolute(String(input.pattern || "")) ? check(String(input.pattern).replace(/[*?{[].*$/, "") || "/") : null);
  if (tool === "Bash") return bashProblem(String(input.command || ""), opts);
  return null; // web tools and to-do lists touch nothing here
}

function bashProblem(cmd, opts) {
  const { root } = opts;
  if (/(^|[\s"'=:(;&|<>])~(\/|\s|$|["';)])/.test(cmd) || /\$\{?HOME\b/.test(cmd) || /\$\{?OLDPWD\b/.test(cmd)) return msg("the home folder", root);
  if (/(^|[;&|]\s*)cd\s*($|[;&|])/.test(cmd)) return msg("cd with no folder goes home", root);
  // Every word that looks like a path, absolute or relative.
  const words = cmd.match(/[^\s"'`;|&<>()]+/g) || [];
  for (let w of words) {
    w = w.replace(/^[A-Za-z_][\w-]*=/, "").replace(/^--?[\w-]+=/, ""); // VAR=/x, --flag=/x
    if (!w || /^[a-z][a-z0-9+.-]*:\/\//i.test(w) || w.startsWith("//") || /^[\w.-]+@[\w.-]+:/.test(w)) continue; // URLs, git@host:repo
    if (w.startsWith("/")) {
      if (!allowed(w, { ...opts, system: true })) return msg(w, root);
    } else if (w === ".." || w.startsWith("../") || w.includes("/../") || w.endsWith("/..")) {
      if (!allowed(path.resolve(root, w), opts)) return msg(w, root);
    } else if (w.includes("/") && (opts.deny || []).length) {
      if (!allowed(path.resolve(root, w), { ...opts, system: true })) return msg(w, root);
    }
  }
  return null;
}
