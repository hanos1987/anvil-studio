// Project leads: one Claude per project, locked to it, with its own chat and
// memory. The main PM talks to them with ask_lead; they write back with
// report_to_pm. Every message between them is logged on both sides: in each
// one's chat, and in the lead's channel log.
//
// Data: <data>/leads/<project id>/ holds the lead's chat.json, its memory
// (cheat sheet, notes, transcripts), its channel.jsonl and its command log.
import fs from "node:fs";
import path from "node:path";
import { PM, FULL_ACCESS } from "./pm.js";
import { Memory } from "./memory.js";
import { Timers } from "./timers.js";

const ASK_WAIT_MS = Number(process.env.LEAD_ASK_WAIT_MS) || 10 * 60 * 1000;

export class LeadHub {
  constructor({ ws, dataDir, assetDir, broadcast, pm }) {
    this.ws = ws;
    this.dir = path.join(dataDir, "leads");
    this.assetDir = assetDir;
    this.broadcastRaw = broadcast;
    this.pm = pm; // the main PM
    this.leads = new Map(); // project id -> PM (lead)
    fs.mkdirSync(this.dir, { recursive: true });
    pm.hub = this;
    // Git Keeper: needs full access (it runs git). STUDIO_KEEPER=off leaves it out.
    this.keeper = null;
    if (FULL_ACCESS && !/^(0|off|false|no)$/i.test(process.env.STUDIO_KEEPER || "")) {
      const dir = path.join(dataDir, "keeper");
      fs.mkdirSync(dir, { recursive: true });
      let k;
      const memory = new Memory({ dir: path.join(dir, "memory"), broadcast, current: () => k?.display || [], agent: "keeper", label: "Git Keeper" });
      k = this.keeper = new PM(ws, dir, assetDir, broadcast, { id: "keeper", keeper: true, hub: this, memory });
    }
    this.sync();
    // The main PM's timers: each fires as a turn of the PM (or a lead).
    this.timers = new Timers({
      file: path.join(dataDir, "timers.json"),
      onChange: (list) => this.broadcastRaw("timers", { timers: list }),
      fire: (t) => {
        const a = this.agent(t.target) || this.pm;
        const late = Date.now() - t.fireAt > 60000 ? ` (it was due ${new Date(t.fireAt).toISOString().slice(0, 16).replace("T", " ")} UTC; Studio was off then)` : "";
        a.send(`[Timer you set, not a message from the person${late}] ${t.note}`, null, { from: "timer" }).catch(() => {});
      },
    });
    // Opening (importing) a project makes its lead.
    ws.on("change", () => this.sync());
  }

  size() {
    return this.leads.size;
  }
  all() {
    return [...this.leads.values()];
  }
  // "pm" is the main PM; anything else is a project id or name.
  agent(id) {
    if (!id || id === "pm") return this.pm;
    if (id === "keeper") return this.keeper;
    return this.leads.get(id) || null;
  }
  find(key) {
    const k = String(key || "").trim().toLowerCase();
    const list = this.all();
    const l = this.leads.get(key) || list.find((x) => x.project.name.toLowerCase() === k) || list.find((x) => x.project.name.toLowerCase().includes(k));
    if (!l) throw new Error(`No lead for "${key}". ${list.length ? `Leads: ${list.map((x) => `${x.project.id} ${x.project.name}`).join(", ")}.` : "Import a project first; its lead comes with it."}`);
    return l;
  }

  // Make a lead for each project in the workspace, and keep their names and folders current.
  sync() {
    let added = false;
    for (const p of this.ws.state.projects || []) {
      const have = this.leads.get(p.id);
      if (have) {
        if (have.project.root !== p.root || have.project.name !== p.name) Object.assign(have.project, { name: p.name, root: p.root });
        continue;
      }
      const dir = path.join(this.dir, p.id);
      fs.mkdirSync(dir, { recursive: true });
      const project = { id: p.id, name: p.name, root: p.root };
      let lead;
      const memory = new Memory({ dir: path.join(dir, "memory"), broadcast: this.broadcastRaw, current: () => lead?.display || [], agent: p.id, label: `the ${p.name} lead` });
      lead = new PM(this.ws, dir, this.assetDir, this.broadcastRaw, { id: p.id, project, hub: this, memory });
      this.leads.set(p.id, lead);
      added = true;
    }
    if (added) this.changed();
  }

  // Tells open tabs the list changed (who's busy, models).
  changed() {
    clearTimeout(this.t);
    this.t = setTimeout(() => this.broadcastRaw("leads", { leads: this.tabs() }), 20);
  }
  // The chats a tab can switch to besides the main PM: the leads, then Git Keeper.
  tabs() {
    const k = this.keeper;
    return k ? [...this.list(), { id: "keeper", name: "Git Keeper", keeper: true, root: "", busy: k.busy, busy_for_seconds: k.busySince ? Math.round((Date.now() - k.busySince) / 1000) : 0, waiting: k.display.some((e) => (e.approvals || []).some((a) => a.state === "pending")), queued: k.queue.length, ...k.modelCfg(), messages: k.display.length }] : this.list();
  }
  list() {
    return this.all().map((l) => {
      const last = [...l.display].reverse().find((e) => e.role === "pm" && (e.text || e.error));
      const waiting = l.display.some((e) => (e.approvals || []).some((a) => a.state === "pending"));
      return { id: l.id, name: l.project.name, root: l.project.root, busy: l.busy, busy_for_seconds: l.busySince ? Math.round((Date.now() - l.busySince) / 1000) : 0, waiting, queued: l.queue.length, team: l.teamOn() ? l.settings.team.roles : [], ...l.modelCfg(), messages: l.display.length, last: last ? (last.text || last.error).slice(0, 200) : "", lastAt: last?.at || null };
    });
  }

  log(lead, dir, text) {
    try {
      fs.appendFileSync(path.join(this.dir, lead.id, "channel.jsonl"), JSON.stringify({ at: new Date().toISOString(), dir, text }) + "\n");
    } catch (err) {
      console.error("Couldn't write the lead channel log:", err.message);
    }
  }
  channel(key, limit = 20) {
    const lead = this.find(key);
    try {
      return fs.readFileSync(path.join(this.dir, lead.id, "channel.jsonl"), "utf8").trim().split("\n").filter(Boolean).slice(-limit).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  }

  // The main PM (or the person, through a command) asks a lead something.
  // Waits for the lead to finish, up to ASK_WAIT_MS; wait: false returns at once
  // and the answer arrives as a report.
  async ask(key, message, { wait = true, from = "pm" } = {}) {
    const lead = this.find(key);
    const text = String(message || "").trim();
    if (!text) throw new Error("What should the lead do? Give it a message.");
    // A lead in the middle of something queues it: it hears about it at its
    // next step, and answers it in its own turn after.
    this.log(lead, from === "pm" ? "pm→lead" : "you→lead", text);
    const run = lead.send(text, null, { from }).then((entry) => {
      const reply = entry.error ? `(error) ${entry.error}` : entry.text || "(no reply)";
      this.log(lead, "lead→pm", reply);
      return { entry, reply };
    });
    if (!wait) {
      run.then(({ reply }) => this.pm.deliver(`${lead.project.name} lead`, `Answer to "${text.slice(0, 80)}": ${reply}`)).catch(() => {});
      return `Sent to the ${lead.project.name} lead. Its answer will come to you as a report.`;
    }
    const timer = new Promise((r) => setTimeout(() => r(null), ASK_WAIT_MS));
    const got = await Promise.race([run, timer]);
    if (!got) {
      run.then(({ reply }) => this.pm.deliver(`${lead.project.name} lead`, `Answer to "${text.slice(0, 80)}": ${reply}`)).catch(() => {});
      return `The ${lead.project.name} lead is still working. Its answer will come to you as a report.`;
    }
    const { entry, reply } = got;
    const did = (entry.actions || []).map((a) => a.name);
    return `${lead.project.name} lead${did.length ? ` (ran ${did.length} command${did.length === 1 ? "" : "s"}: ${[...new Set(did)].slice(0, 12).join(", ")})` : ""}:\n${reply}`;
  }

  // A lead writes to the main PM. The main PM sees it in its chat now and
  // reads it with the person's next message.
  report(lead, message) {
    const text = String(message || "").trim().slice(0, 4000);
    if (!text) throw new Error("Write the report.");
    this.log(lead, "lead→pm", text);
    this.pm.deliver(`${lead.project.name} lead`, text);
    return "Sent to the main PM.";
  }

  // A lead's one-line status, from its memory upkeep, goes on the main PM's
  // cheat sheet. That's all the main PM keeps about a project.
  summarize(lead, line) {
    try {
      this.pm.memory.updateLine({ key: `project ${lead.project.name}`.slice(0, 40), text: line, kind: "topic" }, "upkeep");
    } catch (err) {
      console.error("Couldn't update the project line:", err.message);
    }
  }

  // A lead's chat as it stands, without starting a turn: what it was asked,
  // what it said, and the commands it ran. Newest last, cut to max_chars.
  readChat(key, maxChars = 20000) {
    const lead = this.find(key);
    const lines = lead.display.map((e) => {
      const at = (e.at || "").slice(5, 16).replace("T", " ");
      if (e.role === "user") return `[${at}] ${e.from === "pm" ? "Main PM" : e.from ? `(${e.from})` : "Person"}${e.queued ? " (queued)" : ""}${e.dropped ? " (not sent)" : ""}: ${e.text}`;
      if (e.role === "lead") return `[${at}] Report from ${e.from}: ${e.text}`;
      const did = (e.actions || []).map((a) => `${a.name}${a.ok ? "" : " (failed)"}`);
      return `[${at}] Lead: ${e.text || (did.length || e.error ? "" : "(nothing yet)")}${did.length ? `\n  ran: ${did.join(", ")}` : ""}${e.error ? `\n  error: ${e.error}` : ""}`;
    });
    let out = "";
    for (let i = lines.length - 1; i >= 0; i--) {
      if (out.length + lines[i].length + 1 > maxChars) {
        out = `… (${i + 1} earlier entries left out)\n` + out;
        break;
      }
      out = lines[i] + "\n" + out;
    }
    const head = `${lead.project.name} lead: ${lead.busy ? `working, busy_for_seconds ${Math.round((Date.now() - lead.busySince) / 1000)}` : "idle"}.`;
    return `${head}\n${out.trim() || "(empty chat)"}`;
  }

  // The task board: every chat's plan and what waits on the person, the
  // timers, and the pinned ideas from the main PM's memory.
  board() {
    const pins = this.pm.memory.sheet().lines.filter((l) => l.pinned && l.kind !== "rule").map((l) => ({ id: l.id, key: l.key, text: l.text }));
    return { agents: [this.pm, ...this.all(), ...(this.keeper ? [this.keeper] : [])].map((a) => a.boardRow()), timers: this.timers.view(), pins, at: new Date().toISOString() };
  }

  // Did any lead do anything since t (a message in or out)?
  activeSince(t) {
    return this.all().some((l) => l.busy || l.display.some((e) => Date.parse(e.at) > t));
  }

  // Stops a lead's running turn (a hung or runaway one). Queued messages
  // stay unless clearQueue.
  cancel(key, { clearQueue = false } = {}) {
    const lead = this.find(key);
    const busyFor = lead.busySince ? Math.round((Date.now() - lead.busySince) / 1000) : 0;
    const was = lead.busy;
    if (was) lead.stop();
    const dropped = clearQueue ? lead.dropQueued() : 0;
    this.log(lead, "pm→lead", was ? "(stopped its turn)" : "(stop: it was idle)");
    this.changed();
    return JSON.stringify({ cancelled: was, busy_for_seconds: busyFor, queued_removed: dropped, queued_left: lead.queue.length });
  }

  status(key) {
    const rows = key ? [this.list().find((r) => r.id === this.find(key).id)] : this.list();
    if (!rows.length) return "No leads yet. Each project brought in with project_import gets one.";
    return rows
      .map((r) => {
        const lead = this.leads.get(r.id);
        const chan = this.channel(r.id, 4).map((c) => `    ${c.at.slice(5, 16).replace("T", " ")} ${c.dir}: ${c.text.replace(/\s+/g, " ").slice(0, 160)}`).join("\n");
        const sheet = lead.memory.sheet();
        const busy = r.busy ? `${r.waiting ? "waiting for the person to allow a step" : "working"}, busy_for_seconds ${r.busy_for_seconds}` : "idle";
        return `${r.id} "${r.name}" (${r.root}): ${busy}${r.queued ? `, ${r.queued} message${r.queued === 1 ? "" : "s"} queued` : ""}, model ${r.model}${r.own ? "" : " (same as the main PM)"}, effort ${r.effort}, ${r.messages} chat messages, memory ${sheet.lines.length} lines.${r.last ? `\n  Last said: ${r.last.replace(/\s+/g, " ")}` : ""}${chan ? `\n  Channel with you:\n${chan}` : ""}`;
      })
      .join("\n\n");
  }
}
