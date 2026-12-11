// Project leads: one Claude per project, locked to it, with its own chat and
// memory. The main PM talks to them with ask_lead; they write back with
// report_to_pm. Every message between them is logged on both sides: in each
// one's chat, and in the lead's channel log.
//
// Data: <data>/leads/<project id>/ holds the lead's chat.json, its memory
// (cheat sheet, notes, transcripts), its channel.jsonl and its command log.
import fs from "node:fs";
import path from "node:path";
import { PM } from "./pm.js";
import { Memory } from "./memory.js";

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
    this.sync();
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
    this.t = setTimeout(() => this.broadcastRaw("leads", { leads: this.list() }), 20);
  }
  list() {
    return this.all().map((l) => {
      const last = [...l.display].reverse().find((e) => e.role === "pm" && (e.text || e.error));
      const waiting = l.display.some((e) => (e.approvals || []).some((a) => a.state === "pending"));
      return { id: l.id, name: l.project.name, root: l.project.root, busy: l.busy, waiting, ...l.modelCfg(), messages: l.display.length, last: last ? (last.text || last.error).slice(0, 200) : "", lastAt: last?.at || null };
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
    // A lead in the middle of something finishes first.
    const t0 = Date.now();
    while (lead.busy) {
      if (Date.now() - t0 > ASK_WAIT_MS) throw new Error(`The ${lead.project.name} lead has been busy for a while. Try again later, or check it with get_lead_status.`);
      await new Promise((r) => setTimeout(r, 500));
    }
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

  status(key) {
    const rows = key ? [this.list().find((r) => r.id === this.find(key).id)] : this.list();
    if (!rows.length) return "No leads yet. Each project brought in with project_import gets one.";
    return rows
      .map((r) => {
        const lead = this.leads.get(r.id);
        const chan = this.channel(r.id, 4).map((c) => `    ${c.at.slice(5, 16).replace("T", " ")} ${c.dir}: ${c.text.replace(/\s+/g, " ").slice(0, 160)}`).join("\n");
        const sheet = lead.memory.sheet();
        return `${r.id} "${r.name}" (${r.root}): ${r.busy ? (r.waiting ? "waiting for the person to allow a step" : "working") : "idle"}, model ${r.model}${r.own ? "" : " (same as the main PM)"}, effort ${r.effort}, ${r.messages} chat messages, memory ${sheet.lines.length} lines.${r.last ? `\n  Last said: ${r.last.replace(/\s+/g, " ")}` : ""}${chan ? `\n  Channel with you:\n${chan}` : ""}`;
      })
      .join("\n\n");
  }
}
