// Timers the main PM sets for itself ("check back in an hour", "look at the
// build tomorrow at 9"). Each one fires as a turn of the PM (or a lead), not a
// message to the person. Kept in <data>/timers.json, so a restart keeps them;
// one that came due while Studio was off fires as soon as it starts.
import fs from "node:fs";
import { TZ, nowText } from "./clock.js";

const MAX_DELAY = 2 ** 31 - 1; // setTimeout's limit, about 24.8 days

// "YYYY-MM-DD HH:MM" (or with a T) as a time in the person's zone. Also takes
// a full ISO time with Z or an offset.
export function parseLocal(at, tz = TZ) {
  const s = String(at || "").trim();
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(s)) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) return t;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(s);
  if (!m) throw new Error(`Give "at" as YYYY-MM-DD HH:MM in the person's time (${tz}), like 2026-12-12 09:00.`);
  const [, y, mo, d, h = "9", mi = "00"] = m;
  const want = Date.UTC(+y, +mo - 1, +d, +h, +mi);
  // The zone's offset at that moment, found by formatting a guess in it.
  const offset = (t) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t)).map((p) => [p.type, p.value]));
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second) - t;
  };
  let t = want - offset(want);
  t = want - offset(t);
  return t;
}

export class Timers {
  // fire(timer) runs when one comes due. onChange tells open tabs.
  constructor({ file, fire, onChange = () => {} }) {
    this.file = file;
    this.fireCb = fire;
    this.onChange = onChange;
    this.handles = new Map();
    try {
      this.list = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Array.isArray(this.list)) this.list = [];
    } catch {
      this.list = [];
    }
    for (const t of this.list) this.arm(t);
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.list, null, 1));
    fs.renameSync(tmp, this.file);
    this.onChange(this.view());
  }

  add({ note, minutes, at, target = "pm", by = "pm" }) {
    const text = String(note || "").trim().slice(0, 1000);
    if (!text) throw new Error("Say what to check when it fires.");
    if ((minutes == null || minutes === "") === (at == null || at === "")) throw new Error("Give exactly one of minutes or at.");
    const fireAt = at ? parseLocal(at) : Date.now() + Number(minutes) * 60000;
    if (!Number.isFinite(fireAt)) throw new Error("That time doesn't make sense.");
    if (!(fireAt > Date.now())) throw new Error(`That time is in the past (it's ${nowText()} now).`);
    if (this.list.length >= 100) throw new Error("There are already 100 timers. Cancel some first.");
    const t = { id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, note: text, fireAt, target, by, setAt: Date.now() };
    this.list.push(t);
    this.list.sort((a, b) => a.fireAt - b.fireAt);
    this.save();
    this.arm(t);
    return t;
  }

  arm(t) {
    clearTimeout(this.handles.get(t.id));
    const h = setTimeout(() => this.due(t.id), Math.max(0, Math.min(t.fireAt - Date.now(), MAX_DELAY)));
    h.unref?.();
    this.handles.set(t.id, h);
  }

  due(id) {
    const t = this.list.find((x) => x.id === id);
    if (!t) return;
    if (t.fireAt - Date.now() > 1000) return this.arm(t); // a long one, re-armed in steps
    this.remove(id);
    try {
      this.fireCb(t);
    } catch (err) {
      console.error("Timer failed:", err.message);
    }
  }

  remove(id) {
    const before = this.list.length;
    this.list = this.list.filter((x) => x.id !== id);
    clearTimeout(this.handles.get(id));
    this.handles.delete(id);
    if (this.list.length !== before) this.save();
    return before !== this.list.length;
  }

  view() {
    return this.list.map((t) => ({ id: t.id, note: t.note, target: t.target, fireAt: t.fireAt, when: nowText(new Date(t.fireAt)), in_minutes: Math.max(0, Math.round((t.fireAt - Date.now()) / 60000)) }));
  }

  text() {
    const v = this.view();
    if (!v.length) return "No timers set.";
    return v.map((t) => `${t.id}: ${t.when} (in ${t.in_minutes} min)${t.target !== "pm" ? ` for the ${t.target} lead` : ""}: ${t.note}`).join("\n");
  }
}
