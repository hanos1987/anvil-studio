// Private keys: API keys and tokens the person pastes into Studio (Rodin,
// Meshy and so on). They live in one file outside the code and outside the
// PM's memory, readable only by Studio's user (0600). The browser can add,
// replace and delete them but never reads a value back: it sees each key's
// name and last 4 characters. The PM sees names only. Commands get the values
// as environment variables by name ($MESHY_API_KEY), and any value that shows
// up in what Studio stores or shows (chat, logs, memory) is replaced by its name.
//
// The file: STUDIO_KEYS_FILE, or /etc/anvil-studio.keys.json when Studio runs
// as root, or ~/.config/anvil-studio/keys.json otherwise.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export const KEYS_FILE = path.resolve(
  process.env.STUDIO_KEYS_FILE || (process.getuid?.() === 0 ? "/etc/anvil-studio.keys.json" : path.join(os.homedir(), ".config", "anvil-studio", "keys.json")),
);

// Names that would change how Studio or the PM runs, so a pasted key can't take them over.
const RESERVED = /^(PATH|HOME|USER|LOGNAME|SHELL|PWD|TMPDIR|LANG|TERM|PORT|HOST|BASE_PATH|ANVIL_DATA|SESSION_SECRET|IFS|PS\d|(NODE|NPM|LD|DYLD|PM|LEAD|STUDIO|MCP|CLAUDE|CLAUDE_CODE|BACKEND|PYTHON|GIT|SSH|XDG)_\w*|NODE_OPTIONS)$/;
const NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

let keys = {}; // name -> { value, note, updated }
let onChange = () => {};

export function setup({ broadcast } = {}) {
  load();
  if (broadcast) onChange = () => broadcast("keys", { at: Date.now() });
  apply();
}

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(KEYS_FILE, "utf8"));
    keys = j && typeof j.keys === "object" ? j.keys : {};
  } catch (err) {
    if (err.code !== "ENOENT") console.error(`Couldn't read the keys file ${KEYS_FILE}: ${err.message}`);
    keys = {};
  }
}

function save() {
  fs.mkdirSync(path.dirname(KEYS_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${KEYS_FILE}.tmp${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ keys }, null, 1), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, KEYS_FILE);
}

// Studio's own environment carries the keys, so the PM's commands and the
// programs it starts see them. A key never replaces a setting from the env file.
const fromEnvFile = new Set();
const applied = new Set();
function apply() {
  for (const [name, k] of Object.entries(keys)) {
    if (process.env[name] !== undefined && process.env[name] !== k.value && !applied.has(name)) {
      fromEnvFile.add(name);
      continue;
    }
    process.env[name] = k.value;
    applied.add(name);
  }
}

export function checkName(name) {
  const n = String(name || "").trim().toUpperCase().replace(/[^A-Z0-9_]+/g, "_");
  if (!NAME.test(n)) throw new Error("A key's name is letters, digits and _, starting with a letter, like MESHY_API_KEY.");
  if (RESERVED.test(n)) throw new Error(`${n} is a name Studio uses for its own settings. Pick another, like ${n.replace(/^[A-Z]+_/, "")}_KEY.`);
  return n;
}

export function set(name, value, note) {
  const n = checkName(name);
  const v = String(value ?? "").trim();
  if (!v) throw new Error("Paste the key's value.");
  if (v.length > 8192) throw new Error("That's longer than a key should be (8 KB max).");
  if (/[\r\n]/.test(v)) throw new Error("A key is one line. Paste just the key.");
  const was = keys[n];
  keys[n] = { value: v, note: note !== undefined ? String(note).slice(0, 200) : was?.note || "", updated: new Date().toISOString() };
  save();
  fromEnvFile.delete(n);
  process.env[n] = v;
  applied.add(n);
  onChange();
  return n;
}

export function setNote(name, note) {
  const n = checkName(name);
  if (!keys[n]) throw new Error(`No key ${n}.`);
  keys[n].note = String(note || "").slice(0, 200);
  save();
  onChange();
}

export function remove(name) {
  const n = checkName(name);
  if (!keys[n]) throw new Error(`No key ${n}.`);
  delete keys[n];
  save();
  if (applied.has(n)) delete process.env[n];
  applied.delete(n);
  fromEnvFile.delete(n);
  onChange();
  return n;
}

// What the browser and the PM may see: never a value.
export function list({ last4 = true } = {}) {
  return Object.entries(keys)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, k]) => ({
      name,
      note: k.note || "",
      updated: k.updated,
      ...(last4 ? { last4: k.value.length > 8 ? k.value.slice(-4) : "" } : {}),
      length: k.value.length,
      active: !fromEnvFile.has(name),
    }));
}

export function names() {
  return Object.keys(keys).sort();
}

// The values themselves, for a program's environment.
export function env() {
  return Object.fromEntries(Object.entries(keys).filter(([n]) => !fromEnvFile.has(n)).map(([n, k]) => [n, k.value]));
}

// Swaps every key value in a string (or the strings inside an object) for its name.
export function redact(x) {
  const vals = Object.entries(keys).filter(([, k]) => k.value.length >= 6);
  if (!vals.length) return x;
  const one = (s) => {
    let out = s;
    for (const [n, k] of vals) if (out.includes(k.value)) out = out.split(k.value).join(`[key ${n}]`);
    return out;
  };
  const walk = (v) => {
    if (typeof v === "string") return one(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, w]) => [k, walk(w)]));
    return v;
  };
  return walk(x);
}

// For the PM's prompt: names and whether each is in use, no values.
export function promptNote() {
  const l = list({ last4: false });
  if (!l.length) return "";
  return `

Private keys: the person saved these keys in Studio's Keys panel: ${l.map((k) => `${k.name}${k.note ? ` (${k.note})` : ""}${k.active ? "" : " (not in use: the env file sets this name)"}`).join(", ")}. Your commands and the programs you run get them as environment variables, so use them by name ($${l[0].name} in Bash, process.env.${l[0].name} in Node). You never see the values: don't print, echo, log or write them anywhere, and don't ask the person to paste a key in the chat; they add keys in the 🔑 Keys panel. If a key you need isn't there, ask them to add it there by name.`;
}
