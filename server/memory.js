// The PM's memory, so it doesn't forget what you talked about.
//  - Cheat sheet: one short line per topic, decision or rule. It rides in the
//    PM's system prompt on every turn, so caching and compaction can't drop it.
//    It has a size budget; when it's full, the oldest ordinary lines move into
//    the "older-topics" note (still searchable). Rules and pinned lines stay.
//  - Notes: one markdown file per topic, for the details.
//  - Transcripts: every chat, kept whole (the current one plus each cleared one).
// The main PM has one store; each project lead has its own (see leads.js), and
// can't see the others. The person sees and edits each in the Memory panel.
import fs from "node:fs";
import path from "node:path";
import { redact } from "./keys.js";

export const BUDGET = Math.max(300, Number(process.env.PM_MEMORY_BUDGET) || 1500);
const KINDS = ["topic", "decision", "rule", "todo"];

let mainStore = null;
// The main PM's store. Leads make their own with new Memory(...).
export function setup(opts) {
  mainStore = new Memory(opts);
  return mainStore;
}
export const main = () => {
  if (!mainStore) throw new Error("Memory isn't set up.");
  return mainStore;
};

function writeAtomic(file, text) {
  const tmp = `${file}.tmp${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
export function slugOf(name) {
  const s = String(name || "")
    .toLowerCase()
    .replace(/^note:/, "")
    .replace(/\.md$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  if (!s) throw new Error("Give the note a name, like \"camera-rig\".");
  return s;
}
const today = () => new Date().toISOString().slice(0, 10);
const shortDate = (d) => {
  const t = new Date(`${d}T12:00:00Z`);
  return Number.isNaN(+t) ? d : t.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
};
const keep = (l) => l.pinned || l.kind === "rule";
const fmtLine = (l) => `- ${keep(l) ? "! " : ""}${l.key}: ${l.text} (${shortDate(l.date)}${l.note ? `, note ${l.note}` : ""}) [${l.id}]`;
const words = (t) => String(t).toLowerCase().match(/[a-z0-9][a-z0-9_.-]*/g) || [];

export class Memory {
  // dir: where it lives. broadcast: tells open tabs it changed. current: the
  // chat being written now, so search covers it. label: whose memory, for prompts.
  constructor({ dir, broadcast, current, agent = "pm", label = "the PM" }) {
    this.dir = dir;
    this.agent = agent;
    this.label = label;
    this.sheetFile = path.join(dir, "cheatsheet.json");
    this.notesDir = path.join(dir, "notes");
    this.chatsDir = path.join(dir, "transcripts");
    for (const x of [dir, this.notesDir, this.chatsDir]) fs.mkdirSync(x, { recursive: true });
    this.notify = broadcast ? () => broadcast("memory", { at: Date.now(), agent }) : () => {};
    this.currentChat = current || (() => []);
  }

  // ---------- files ----------
  loadSheet() {
    try {
      const s = JSON.parse(fs.readFileSync(this.sheetFile, "utf8"));
      return { lines: Array.isArray(s.lines) ? s.lines : [], nextId: s.nextId || 1 };
    } catch {
      return { lines: [], nextId: 1 };
    }
  }
  saveSheet(s) {
    writeAtomic(this.sheetFile, JSON.stringify(s, null, 1));
    this.notify();
  }

  notePath(slug) {
    return path.join(this.notesDir, `${slug}.md`);
  }

  // ---------- the cheat sheet ----------
  sheet() {
    const s = this.loadSheet();
    const text = s.lines.map(fmtLine).join("\n");
    return { lines: s.lines, used: text.length, budget: BUDGET, text };
  }

  // The block that goes at the end of the PM's system prompt, every turn.
  // scope: an extra line on what this memory covers (a lead's project, say).
  // text: the sheet as it was when the chat started (kept the same so the
  // cached prompt stays valid); later changes come in the person's message.
  promptBlock(scope = "", frozen = null) {
    const text = frozen ?? this.sheet().text;
    return `

## Memory (protected: this block is part of every turn and is never trimmed)
Cheat sheet of what you and the person talked about, one line each. "!" marks their rules and pinned lines; always follow the rules. A line only tells you a topic exists: before you answer about earlier work or act on a topic here, read its note (memory_read) or search the notes and old chats (memory_search). Don't guess from the line.
When something is decided, a rule is given, or a new topic comes up, update the sheet (cheat_sheet_update) and put the details in a note (memory_write). Keep lines terse. Never drop a rule.${scope ? `\n${scope}` : ""}
${text || "(empty so far)"}`;
  }

  enforceBudget(s) {
    const moved = [];
    const size = () => s.lines.map(fmtLine).join("\n").length;
    while (size() > BUDGET) {
      // The least recently used goes first; on the same day, plain topics before decisions and to-dos.
      const age = (l) => `${l.used || l.date}${l.kind === "topic" ? 0 : 1}`;
      const victim = s.lines.filter((l) => !keep(l)).sort((a, b) => age(a).localeCompare(age(b)))[0];
      if (!victim) break; // only rules and pinned lines left: they stay, over budget or not
      s.lines = s.lines.filter((l) => l !== victim);
      moved.push(victim);
    }
    if (moved.length) {
      const add = moved.map((l) => `- ${l.key}: ${l.text} (${l.date}${l.note ? `, note ${l.note}` : ""})`).join("\n");
      const file = this.notePath("older-topics");
      const head = fs.existsSync(file) ? "" : "# Older topics\nLines that moved off the cheat sheet to keep it short. Search finds them.\n\n";
      fs.appendFileSync(file, `${head}${add}\n`);
    }
    return moved;
  }

  // Add or change one line, matched by id or by key. by: "you" or "pm".
  updateLine(args, by = "pm") {
    // A pasted key never lands in memory, only its name.
    const { id, key, text, note, kind, pin, remove } = redact(args);
    const s = this.loadSheet();
    let l = id ? s.lines.find((x) => x.id === id) : null;
    if (!l && key) l = s.lines.find((x) => x.key.toLowerCase() === String(key).trim().toLowerCase());
    if (id && !l) throw new Error(`No cheat-sheet line ${id}.`);
    if (remove) {
      if (!l) throw new Error("Which line? Give its id or key.");
      if (keep(l) && by !== "you") throw new Error(`"${l.key}" is ${l.kind === "rule" ? "a rule" : "pinned"}, so only the person can remove it (in the Memory panel). Change its text instead if it's out of date.`);
      s.lines = s.lines.filter((x) => x !== l);
      this.saveSheet(s);
      return `Removed "${l.key}" from the cheat sheet.`;
    }
    const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
    if (!l) {
      if (!clean(key, 40) || !clean(text, 200)) throw new Error("A new line needs a key (a few words) and text.");
      l = { id: `m${s.nextId++}`, key: clean(key, 40), text: "", note: null, kind: "topic", pinned: false, date: today() };
      s.lines.push(l);
    }
    if (key !== undefined && clean(key, 40)) l.key = clean(key, 40);
    if (text !== undefined && clean(text, 200)) l.text = clean(text, 200);
    if (note !== undefined) l.note = note ? slugOf(note) : null;
    if (kind !== undefined) {
      if (!KINDS.includes(kind)) throw new Error(`kind is one of ${KINDS.join(", ")}.`);
      if (l.kind === "rule" && kind !== "rule" && by !== "you") throw new Error("Only the person can turn a rule into something else.");
      l.kind = kind;
    }
    if (pin !== undefined) l.pinned = !!pin;
    l.date = today();
    const moved = this.enforceBudget(s);
    this.saveSheet(s);
    return `Cheat sheet: "${l.key}" saved as ${l.id}.${moved.length ? ` To stay under ${BUDGET} characters, ${moved.map((m) => `"${m.key}"`).join(", ")} moved to the older-topics note.` : ""}`;
  }

  // Mark lines the PM just read about, so the budget keeps the fresh ones.
  touch(ids) {
    const s = this.loadSheet();
    let hit = false;
    for (const l of s.lines) if (ids.includes(l.id)) (l.used = today()), (hit = true);
    if (hit) writeAtomic(this.sheetFile, JSON.stringify(s, null, 1));
  }

  // ---------- notes ----------
  listNotes() {
    return fs
      .readdirSync(this.notesDir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => {
        const st = fs.statSync(path.join(this.notesDir, f));
        const first = fs.readFileSync(path.join(this.notesDir, f), "utf8").split("\n", 1)[0];
        return { slug: f.slice(0, -3), title: first.replace(/^#\s*/, "") || f.slice(0, -3), size: st.size, updated: st.mtime.toISOString() };
      })
      .sort((a, b) => b.updated.localeCompare(a.updated));
  }
  readNote(name) {
    const slug = slugOf(name);
    if (!fs.existsSync(this.notePath(slug))) throw new Error(`No note "${slug}". Notes: ${this.listNotes().map((n) => n.slug).join(", ") || "none yet"}.`);
    return { slug, text: fs.readFileSync(this.notePath(slug), "utf8") };
  }
  writeNote(args) {
    const { note, title, content, append } = redact(args);
    const slug = slugOf(note);
    const file = this.notePath(slug);
    const body = String(content ?? "").trim();
    if (!body) throw new Error("The note needs some content.");
    if (body.length > 200000) throw new Error("That's too long for one note. Split it.");
    if (append && fs.existsSync(file)) {
      fs.appendFileSync(file, `\n${body}\n`);
    } else {
      const head = `# ${String(title || slug).replace(/\n/g, " ").slice(0, 120)}\n\n`;
      writeAtomic(file, body.startsWith("# ") ? `${body}\n` : `${head}${body}\n`);
    }
    // A line that points at this note is fresh again.
    const s = this.loadSheet();
    const l = s.lines.find((x) => x.note === slug);
    if (l) (l.used = today()), writeAtomic(this.sheetFile, JSON.stringify(s, null, 1));
    this.notify();
    return slug;
  }
  deleteNote(name) {
    const slug = slugOf(name);
    if (!fs.existsSync(this.notePath(slug))) throw new Error(`No note "${slug}".`);
    fs.unlinkSync(this.notePath(slug));
    this.notify();
    return slug;
  }

  // ---------- transcripts ----------
  // A cleared chat is kept whole, so it can still be searched.
  archiveChat(display) {
    const msgs = (display || []).filter((e) => e.text).map((e) => ({ role: e.role, text: redact(e.text), at: e.at }));
    if (!msgs.length) return null;
    const name = `${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    writeAtomic(path.join(this.chatsDir, name), JSON.stringify(msgs));
    this.notify();
    return name.slice(0, -5);
  }
  chats() {
    const out = [{ name: "current", msgs: (this.currentChat() || []).filter((e) => e.text).map((e) => ({ role: e.role, text: e.text, at: e.at })) }];
    for (const f of fs.readdirSync(this.chatsDir).filter((f) => f.endsWith(".json")).sort().reverse()) {
      try {
        out.push({ name: f.slice(0, -5), msgs: JSON.parse(fs.readFileSync(path.join(this.chatsDir, f), "utf8")) });
      } catch {}
    }
    return out;
  }

  // ---------- search ----------
  search(q, limit = 8) {
    const terms = [...new Set(words(q).filter((w) => w.length > 1))];
    if (!terms.length) throw new Error("Search for a few words.");
    const docs = [];
    for (const l of this.loadSheet().lines) docs.push({ ref: `sheet:${l.id}`, when: l.date, text: `${l.key}: ${l.text}` });
    for (const n of this.listNotes()) {
      const text = fs.readFileSync(this.notePath(n.slug), "utf8");
      // Search notes by paragraph, so a hit points at the right part.
      text.split(/\n\s*\n/).forEach((para, i) => para.trim() && docs.push({ ref: `note:${n.slug}`, part: i, when: n.updated.slice(0, 10), text: para }));
    }
    for (const c of this.chats()) c.msgs.forEach((m, i) => docs.push({ ref: `chat:${c.name}#${i}`, when: (m.at || "").slice(0, 10), text: `${m.role === "user" ? "Person" : "PM"}: ${m.text}` }));
    const df = Object.fromEntries(terms.map((t) => [t, docs.filter((d) => d.text.toLowerCase().includes(t)).length]));
    const N = docs.length || 1;
    const scored = [];
    for (const d of docs) {
      const low = d.text.toLowerCase();
      let score = 0, found = 0, first = -1;
      for (const t of terms) {
        let n = 0, at = low.indexOf(t);
        if (at >= 0 && (first < 0 || at < first)) first = at;
        while (at >= 0 && n < 20) (n++, (at = low.indexOf(t, at + t.length)));
        if (n) found++, (score += (1 + Math.log(n)) * Math.log(1 + N / (1 + df[t])));
      }
      if (!found) continue;
      score *= found / terms.length; // all the words beat some of them
      if (d.ref.startsWith("sheet:")) score *= 1.5;
      if (d.ref.startsWith("note:")) score *= 1.2;
      const start = Math.max(0, first - 80);
      scored.push({ ref: d.ref, when: d.when, score: Math.round(score * 100) / 100, snippet: (start ? "…" : "") + d.text.slice(start, start + 280).replace(/\s+/g, " ") + (d.text.length > start + 280 ? "…" : "") });
    }
    scored.sort((a, b) => b.score - a.score);
    // One hit per note is enough; read the note for the rest.
    const seen = new Set();
    return scored.filter((r) => (r.ref.startsWith("note:") ? !seen.has(r.ref) && seen.add(r.ref) : true)).slice(0, Math.min(25, Math.max(1, limit)));
  }

  // Read a note, a cheat-sheet line, or a stretch of an old chat by the ref search gave.
  read(ref) {
    const r = String(ref || "").trim();
    const chat = /^chat:([\w-]+)#(\d+)$/.exec(r);
    if (chat) {
      const c = this.chats().find((x) => x.name === chat[1]);
      if (!c) throw new Error(`No chat ${chat[1]}.`);
      const i = Number(chat[2]);
      const from = Math.max(0, i - 3), to = Math.min(c.msgs.length, i + 4);
      return `Chat ${c.name}, messages ${from}-${to - 1} of ${c.msgs.length}:\n\n` + c.msgs.slice(from, to).map((m, k) => `[${from + k}] ${m.role === "user" ? "Person" : "PM"} (${(m.at || "").slice(0, 16).replace("T", " ")}): ${m.text.slice(0, 6000)}`).join("\n\n");
    }
    const line = /^sheet:(m\d+)$/.exec(r);
    if (line) {
      const l = this.loadSheet().lines.find((x) => x.id === line[1]);
      if (!l) throw new Error(`No line ${line[1]}.`);
      this.touch([l.id]);
      return fmtLine(l) + (l.note ? `\n\n${this.readNote(l.note).text}` : "");
    }
    const { slug, text } = this.readNote(r);
    this.touch(this.loadSheet().lines.filter((l) => l.note === slug).map((l) => l.id));
    return text.length > 60000 ? `${text.slice(0, 60000)}\n… (cut; search for the part you need)` : text;
  }

  overview() {
    return { ...this.sheet(), notes: this.listNotes(), chats: fs.readdirSync(this.chatsDir).filter((f) => f.endsWith(".json")).length };
  }

  // ---------- upkeep ----------
  // After each turn a small, cheap model looks at what was said and updates the
  // sheet and notes. Its answer is checked here: it can't remove rules or pinned
  // lines, and the budget still holds.
  // who: "PM" or "lead". scope: what this memory should and shouldn't hold.
  // summary: also ask for one line on where the project stands (leads).
  upkeepPrompt({ user, reply, actions, who = "PM", scope = "", summary = "" }) {
    const { text } = this.sheet();
    return `You keep the memory of ${who === "PM" ? "a project manager" : `the lead for one project, ${summary}`}. Below is its cheat sheet and the latest exchange. Decide what to remember.${scope ? `\n${scope}` : ""}

Cheat sheet now (${BUDGET} characters max; "!" lines are rules or pinned):
${text || "(empty)"}

Notes: ${this.listNotes().map((n) => n.slug).join(", ") || "none"}

The person (or the main PM) said:
${String(user).slice(0, 6000)}

The ${who} answered${actions?.length ? ` (it ran: ${actions.slice(0, 30).join(", ")})` : ""}:
${String(reply || "").slice(0, 6000)}

Reply with JSON only, no prose:
{"lines":[{"id":"m3 (to change a line; leave out for a new one)","key":"2-4 words","text":"what was decided or talked about, under 120 characters","kind":"topic|decision|rule|todo","note":"note-slug or omit"}],"notes":[{"note":"slug","title":"Title","append":"details worth keeping: facts, numbers, file names, decisions, in a few short lines"}]${summary ? `,"summary":"one line under 120 characters: where ${summary} stands now, or omit if nothing changed"` : ""}}

Rules: kind "rule" only for a standing instruction the person gave in their own words ("always…", "never…", "I want…"). Change an existing line rather than adding a near-copy. Leave out small talk, one-off steps and anything already on the sheet. Never write passwords, keys or tokens. If nothing is worth remembering, reply {"lines":[],"notes":[]}.`;
  }
  applyUpkeep(raw) {
    let j;
    try {
      j = JSON.parse(String(raw).replace(/^[^{]*/, "").replace(/[^}]*$/, ""));
    } catch {
      return { log: "upkeep: no JSON", summary: null };
    }
    const done = [];
    const secret = /(sk-[a-z0-9-]{10,}|token\s*[:=]|password\s*[:=]|-----BEGIN)/i;
    for (const n of Array.isArray(j.notes) ? j.notes.slice(0, 5) : []) {
      if (!n?.note || !n.append || secret.test(n.append)) continue;
      try {
        const exists = fs.existsSync(this.notePath(slugOf(n.note)));
        this.writeNote({ note: n.note, title: n.title, content: `${exists ? `\n_${today()}_\n` : ""}${String(n.append).slice(0, 4000)}`, append: exists });
        done.push(`note ${slugOf(n.note)}`);
      } catch {}
    }
    for (const l of Array.isArray(j.lines) ? j.lines.slice(0, 8) : []) {
      if (!l?.text || secret.test(l.text)) continue;
      try {
        const id = /^m\d+$/.test(l.id || "") ? l.id : undefined;
        this.updateLine({ id, key: l.key, text: l.text, kind: KINDS.includes(l.kind) ? l.kind : undefined, note: l.note || undefined }, "upkeep");
        done.push(`line ${l.key || id}`);
      } catch {}
    }
    const summary = typeof j.summary === "string" && j.summary.trim() && !secret.test(j.summary) ? j.summary.replace(/\s+/g, " ").trim().slice(0, 160) : null;
    return { log: done.length ? `upkeep: ${done.join(", ")}` : "upkeep: nothing new", summary };
  }
}
