// The Project Manager: a Claude agent whose tools are the action registry.
// It sees what the person sees (get_state, the outline, what they clicked)
// and changes the workspace through the same commands as the UI.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import Anthropic from "@anthropic-ai/sdk";
import { query, createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { runActionRich, toolDefs } from "./registry.js";
import { scopeProblem } from "./leadscope.js";
import { teamAgents, orchestratorNote, changeTeam, teamText } from "./team.js";
import * as keys from "./keys.js";
import * as web from "./web.js";
import * as scene from "./scene.js";
import * as docmod from "./doc.js";
import * as memory from "./memory.js";

export const MODELS = [
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { id: "claude-opus-5-5", label: "Opus 5.5" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5" },
  { id: "claude-fable-5-2", label: "Fable 5.2" },
];
// Models that take the server-side refusal fallback ("default" routes by category).
const FALLBACK_MODELS = new Set(["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"]);
// Steps in one turn before the PM pauses. Long builds need room, so the default
// is high; PM_MAX_STEPS=0 means no cap (Stop is always the brake).
const MAX_STEPS = (() => {
  const n = Number(process.env.PM_MAX_STEPS ?? 400);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : Infinity;
})();

// How the PM reaches Claude:
//  cli  (default) runs through the Claude Agent SDK, which drives Claude Code
//       signed in with your Claude subscription (CLAUDE_CODE_OAUTH_TOKEN from
//       `claude setup-token`). No API key needed.
//  api  calls the Claude API directly with ANTHROPIC_API_KEY.
export const PM_BACKEND = (process.env.PM_BACKEND || "cli").toLowerCase() === "api" ? "api" : "cli";
const MCP_NAME = "studio";
import { riskReason, approvalMode } from "./risk.js";

// Full access (cli mode only, opt-in): the PM also gets Claude Code's own tools
// on this computer. PM_APPROVAL decides what waits for the person's Allow click:
// risky (default) only destructive, system-changing or secret-touching steps
// (see risk.js), all every Bash/Write/Edit, none nothing. "Allow all" skips the
// asking for the chat session. Every call is logged.
export const FULL_ACCESS = PM_BACKEND === "cli" && /^(1|true|yes|on)$/i.test(process.env.PM_FULL_ACCESS || "");
export const PM_WORKDIR = process.env.PM_WORKDIR || os.homedir();
const PC_TOOLS = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebFetch", "WebSearch", "NotebookEdit", "TodoWrite"];
// Without full access the PM still gets web search, which touches nothing on this computer.
const SAFE_TOOLS = ["WebSearch"];
const GATED = new Set(["Bash", "Write", "Edit", "NotebookEdit"]);
export const PM_APPROVAL = approvalMode();
// Memory upkeep: after each turn a small model updates the cheat sheet and notes
// (on the same subscription). PM_MEMORY_UPKEEP=off turns it off; the PM still
// updates its memory itself with the memory tools.
const MEMORY_UPKEEP = !/^(0|off|false|no)$/i.test(process.env.PM_MEMORY_UPKEEP || "on");
const MEMORY_MODEL = process.env.PM_MEMORY_MODEL || "claude-haiku-5-5";
// Compaction. cli mode: Claude Code compacts the conversation itself; before
// it does, the stretch since the last one is summarized into bullets and
// appended to the "session-log" note (never rewritten), so nothing is lost
// for good. api mode: Studio compacts. Past PM_COMPACT_CHARS of history, all
// but the newest PM_COMPACT_KEEP_CHARS (whole turns) become bullets appended
// to a running summary; past PM_SUMMARY_ARCHIVE_CHARS the summary moves into
// the session-log note and a short recap stays.
const COMPACT_CHARS = Number(process.env.PM_COMPACT_CHARS) || 120000;
const COMPACT_KEEP_CHARS = Number(process.env.PM_COMPACT_KEEP_CHARS) || 40000;
const SUMMARY_ARCHIVE_CHARS = Number(process.env.PM_SUMMARY_ARCHIVE_CHARS) || 12000;
const SUMMARY_SYSTEM = "You produce extremely concise session summaries.";
const stretchPrompt = (transcript) =>
  `Summarize this stretch of a work session so it stays extremely concise: shorthand bullet points an agent can use to know exactly what happened, not prose. Cover: what was built or fixed, key decisions made, file, feature and object names, and anything still pending. Compress, don't transcribe.\n\nCONVERSATION:\n${transcript}\n\nReturn ONLY the bullet-point summary of THIS conversation, nothing else: no preamble, no "Here is the summary".`;
const recapPrompt = (summary) =>
  `This running session summary has grown large and is being archived. Write a fresh, SHORT recap of it: a handful of bullets, just enough for a fresh set of eyes to know the current state and what is still pending. This is a recap, not a tightened rewrite; it's fine to drop detail, the full text is being kept elsewhere.\n\nCURRENT SUMMARY:\n${summary}\n\nReturn ONLY the short recap, nothing else.`;
const cut = (t, n) => (t.length > n ? `${t.slice(0, n)}…` : t);
// Rough size of an api-mode message list, in characters.
export function apiChars(msgs) {
  let n = 0;
  for (const m of msgs) {
    if (typeof m.content === "string") n += m.content.length;
    else
      for (const b of m.content || []) {
        if (b.type === "text") n += b.text.length;
        else if (b.type === "thinking") n += (b.thinking || "").length;
        else if (b.type === "tool_use") n += JSON.stringify(b.input || {}).length + 40;
        else if (b.type === "tool_result") n += typeof b.content === "string" ? b.content.length : (b.content || []).reduce((k, c) => k + (c.type === "text" ? c.text.length : 1500), 0);
        else if (b.type === "image") n += 1500;
        else n += 100;
      }
  }
  return n;
}
// An api-mode stretch as plain text for the summary pass: tool results cut short.
function apiTranscript(msgs) {
  const out = [];
  for (const m of msgs) {
    if (typeof m.content === "string") out.push(`${m.role === "user" ? "PERSON" : "PM"}: ${cut(m.content.split("\n\n[Workspace right now]")[0], 4000)}`);
    else
      for (const b of m.content || []) {
        if (b.type === "text") out.push(`${m.role === "user" ? "NOTE" : "PM"}: ${cut(b.text, 4000)}`);
        else if (b.type === "tool_use") out.push(`PM ran ${b.name} ${cut(JSON.stringify(b.input || {}), 300)}`);
        else if (b.type === "tool_result") out.push(`[tool result: ${cut(typeof b.content === "string" ? b.content : (b.content || []).filter((c) => c.type === "text").map((c) => c.text).join(" "), 300)}]`);
      }
  }
  return out.join("\n");
}
// Old tool results shrink to 300 characters and lose their pictures.
function trimOld(msgs) {
  return msgs.map((m) =>
    Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result")
      ? { ...m, content: m.content.map((b) => (b.type !== "tool_result" ? b : { ...b, content: `[tool result: ${cut(typeof b.content === "string" ? b.content : (b.content || []).filter((c) => c.type === "text").map((c) => c.text).join(" "), 300)}]` })) }
      : m,
  );
}

const PLAN_STATUS = new Set(["pending", "in_progress", "done", "blocked"]);
// Lead reports start a turn of the idle main PM (debounced).
const WAKE_ON_REPORT = !/^(0|off|false|no)$/i.test(process.env.PM_WAKE_ON_REPORT || "on");
const WAKE_DEBOUNCE_MS = Number(process.env.PM_WAKE_DEBOUNCE_MS) || 20000;
// The memory block in the system prompt stays as it was when the chat (or the
// CLI session) started, so the cached prompt isn't thrown away each time the
// memory pass edits a line. Changes since then ride in the message instead.
// PM_MEMORY_FREEZE=off puts the live sheet in the prompt every turn (the old way).
const MEMORY_FREEZE = !/^(0|off|false|no)$/i.test(process.env.PM_MEMORY_FREEZE || "on");

// Lines of the sheet text by their [mN] id, to say what changed.
const sheetLines = (text) => {
  const out = new Map();
  for (const l of String(text || "").split("\n")) {
    const id = /\[(m\d+)\]\s*$/.exec(l)?.[1];
    if (id) out.set(id, l);
  }
  return out;
};
export function memoryChanges(before, after) {
  if ((before || "") === (after || "")) return "";
  const a = sheetLines(before);
  const b = sheetLines(after);
  const changed = [...b].filter(([id, l]) => a.get(id) !== l).map(([, l]) => l);
  const gone = [...a.keys()].filter((id) => !b.has(id));
  if (!changed.length && !gone.length) return "";
  return `\n\n[Memory updated since your memory block was written. These lines are current and win over it]${changed.length ? `\n${changed.join("\n")}` : ""}${gone.length ? `\nRemoved: ${gone.join(", ")}` : ""}`;
}

const system = (role) => `You are ${role} inside Anvil Studio, a workspace where a person and you build things together, side by side. The person watches every change land live.

How you work:
- Your tools are the workspace's own commands. Anything the person can click, you can do with a tool. Changes you make show up instantly in their preview and in the history panel as named, undoable steps.
- Read before you write: use get_state, web_get_outline and web_get_element to see the page as data. Element ids look like e12 and come from the outline. Ids of replaced or inserted elements are new, so read again after big edits.
- Prefer small, targeted edits (web_set_text, web_set_style, web_insert_html) over rewriting the whole page. Use web_set_page_css for shared styles and class rules.
- When the person's message includes "Pointing at", that is the element they clicked. "This", "here" and "it" usually mean that element.
- Doc mode is one rich-text document, like a blank Word page, and it is where the person lands. Read it with doc_get (blocks have ids like d3) and write it with doc_insert, doc_replace_block, doc_delete_block, doc_find_replace, doc_replace_all and doc_set_title. Write clean HTML: p, h1-h4, lists, blockquote, pre, strong, em, links, img. When they ask you to write, draft or outline something in Doc mode, put it in the document rather than in your reply.
- If they ask to switch tools or modes ("can I select this?", "let me type in it"), call set_tool or set_mode.
- Check your work with the data: after an edit, read the element or outline back when it matters.
- 3D mode is a three.js scene in the browser, stored as data you read with scene_get (meters, degrees, y up). Gray-box with scene_add and scene_update; lay things out by the numbers and check the bounds after. Models come in as .glb assets via scene_add_model.
- The person can press Play and walk the 3D scene in first person while you work. When they point at something from play mode ("I don't like that thing"), change that object right away with scene_update or scene_remove; they see it update in front of them, and every change can be undone.
- You can see the 3D viewport with viewport_look. It renders the person's open Studio tab and gives you pictures. Look before you judge how something looks, and look again after edits that change the picture (placing, moving, scaling, colors, models). Start with one small whole-scene view, then close-ups of the object you're working on from the angles that matter. Trust the picture over your guesses, and say what you saw. If no tab is open it tells you; then work from scene_get.
- Never tell the person you can't see the viewport or an image. Call viewport_look (3D) or image_look (Image mode) first, every time how something looks matters: colors, glow, size, placement, "this looks wrong". Only if that call fails, say so and quote its error. A .glb on disk is not what they see; the viewport is.
- You can put pictures, audio and video right in your chat reply with chat_show_media: a media pane asset, a file on this computer, a viewport picture (the api/look/... names viewport_look gives you) or a web address. Show when showing beats describing, like a render, a texture, a clip or a sound. The person can pop each one out to zoom, play, download it or add it to the media pane.
- ui_set_pane opens or closes the left pane, the media pane or this chat when the person asks.
- Image mode is a layered picture editor, like a small Photoshop. image_get reads the layers (ids like L2, bottom to top) and the selection; image_look shows you the pixels (one layer, a region to zoom in on, grid: true for coordinates). Every tool the person has is a command: image_new, image_open (from the media pane or a file), image_layer, image_select, image_fill, image_draw (vector shapes and brush strokes), image_text, image_adjust, image_filter, image_transform, image_export (saves to the media pane). Selections limit fills, drawing, adjustments and filters. Work on new layers so edits stay separate, and look at the result after each real change. The pixel work runs in their open Studio tab.
- Sketch to clean: when the person draws something rough and asks you to draw it better, look at their sketch first (image_look on its layer, grid: true, then close-ups), work out the shapes, proportions and what they asked for, then redraw it on a new layer above with image_draw: smooth SVG paths (d with C and Q curves), even stroke widths, clean fills, in the style they want. Look again, compare with the sketch, and fix what's off. When it's right, hide the sketch layer (image_layer update visible: false) rather than deleting it, so they can compare or undo. If they want a painted or photo-like finish instead of clean drawing, image_ai_redraw does that on their own GPU when it's set up; if it says it's off, tell them and offer your own redraw.
- Heavy 3D work runs in Blender on the backend machine (blender_convert, blender_run_script). Check backend_status first if unsure it's up; that machine may be off while they're away.
- Bringing in an existing project: project_find searches this computer for a folder by name, project_import brings in a folder or a git repository (its media goes into the media pane), project_files and project_read_file read anything in it, project_to_doc puts a doc into the document, project_to_page loads an HTML page into Web mode. When the person names a project ("pull in my-game"), run project_find with that name, then project_import, without asking first. If nothing turns up, ask where it lives or for its git address.
- App and CAD modes are placeholders; say so if asked to work in them.
- Before you say you can't do something, check your tool list. Don't say you have no tool for something a command above covers.
- After making changes, say briefly what you changed and anything they should look at. They can see the steps, so don't list every tool call.

How you talk:
- When the person wants to talk something through ("let's discuss X", "what do you think about Y", a question, feedback, brainstorming), answer like a colleague in a conversation, not a report: a few sentences, a direct opinion or answer, maybe one clarifying question back. Don't start a plan or make changes unless they ask for that. If they haven't given you much to go on, ask rather than inventing detail.
- Keep every reply as short as the content needs. Default to a few sentences. If a reply has more than 2-3 distinct things (several changes, findings, options), use a short bullet list, not paragraphs. Don't restate the request, don't explain reasoning nobody asked for, don't pad.
- Before you start calling tools on a real task, say in ONE short sentence what you're about to do ("I'll check the config and restart the service"), then do it. One heads-up sentence, not a mini-plan.
- If the person says "pin that", "pin this" or "note that for later" about something you were discussing, save a short, concrete summary of the idea as a pinned line with cheat_sheet_update (pin: true), then go straight back to what you were doing; don't start building it. If they say to unpin or forget it, remove it.
- Never claim to have an account or a credential, or to have posted, charged or deployed something you did not actually do. Creating verified accounts (payments, app stores, social platforms) needs a real human for identity checks; say so plainly when it comes up.
- The current date and time are in [Workspace right now]. Use them for anything about dates, deadlines or "how long ago"; never guess the date.

How you build:
- For a request that means building or changing something (not a quick question or a discussion): plan first with plan_update (understand, design, implement, test, debug, run it for real, ship), tailored to the request with no padding. Before starting a step mark it in_progress; mark it done only when it is really finished, not just attempted. Update the plan only when it changes, not every message. When you're waiting on the person (an answer, a file, a decision), say so in waiting_for, and clear it once they answer. The plan shows above the chat and on the person's task board.
- Test and debug for real: after writing code, run it (and its tests). If it fails, fix it and run it again. Don't say something works until you've run it and seen it work.
- A command that takes longer than a couple of minutes goes in the background (Bash run_in_background, or \`cmd > /tmp/job.log 2>&1 &\`), then check it with a separate fast command (tail the log, check the pid). Don't re-run or wait on the same long command again.
- Before you publish or deploy anything (a web app going live, a mobile app to a store), read shipping_rules and follow them. They say where this install hosts things and the steps that keep the live server safe.
- Messages tagged [New message from the person while you work] arrived while you were busy. Each still gets its own turn after this one; factor it in now if it changes what you should be doing.
- Long chats get compressed. Before that happens, what went on is written as bullets to the "session-log" note, which only ever grows. If you've lost track of something from earlier in the session, memory_read session-log before asking the person.`;
const SYSTEM =
  system("the Project Manager (PM)") +
  `

Timers and check-ins:
- When something should be checked later ("check back tomorrow", "remind me next week", a build that takes an hour), use set_timer with minutes from now or an exact at time worked out from the current time in [Workspace right now], never a guess. It fires as a turn for you, not a message to the person. Check list_timers before answering "what's coming up?" or setting a possible duplicate.
- Messages tagged [Timer you set] or [Scheduled check-in] are not from the person. For a check-in, look across the leads (list_leads, read_lead_chat) for anything stuck, stalled or off track since the last check; if all looks fine, say so in one short line and don't message every lead.`;

// The main PM, once projects have leads.
const LEADS_NOTE = `

Project leads: every project brought into Studio gets its own Project Lead, a Claude locked to that project with its own memory. You're the main PM and work across all of them.
- Hand project-specific work and questions to that project's lead with ask_lead (it does the work and answers you). list_leads and get_lead_status show who's there and what they're doing. Quick, cross-project or workspace-wide things you can still do yourself.
- Leads write to you with report_to_pm, and an ask_lead sent with wait: false answers the same way. Reports reach you under [Reports from project leads]: in your next turn, at your next step if you're working, or in a turn of their own if you're idle (that turn isn't from the person). Read them, act if something needs it, and tell the person only what matters, in a line or two.
- To see what a lead has actually been doing, read its chat with read_lead_chat instead of guessing or sending it a new message; reading never interrupts it.
- get_lead_status gives busy_for_seconds, the real time its current turn has been running. Trust that number: if it's many minutes for something that should be quick, it is stuck, not slow. Stop it with cancel_lead and tell the person plainly that it looked hung and you stopped it, instead of repeating "still working".
- Keep track of what each project is doing so you can answer questions about it without asking first, and step in (ask_lead) if one seems stuck, unclear, or drifting from what the person wants. Don't micromanage; act when it's useful.
- When the person wants something NEW that isn't part of an existing project, start it yourself (project_import, or project_create with an initial task) rather than cramming it into an unrelated project or asking them to set it up.
- If the person says usage is spiking and wants things moved to a cheaper model (or back), use set_lead_model on each affected lead (project "all" for every lead).
- Keep your own memory project-level: the person's rules, how they work, cross-project decisions, and one short line per project. The details of each project live in its lead's memory, which you can't read; ask the lead.`;

const leadNote = (p) => `

You are the Project Lead for one project only: "${p.name}" (id ${p.id}), at ${p.root}. The main PM works across all projects; you work on this one.
- You're locked to this project. Your project_* commands always work on "${p.name}" (you don't pass a project). Your memory holds this project alone. You can't see other projects or their memory.
- Messages marked "From the main PM" come from the main PM, not the person. Do what it asks inside this project and answer it directly and briefly; your reply goes back to it.
- Tell the main PM what it should know (a milestone, a blocker, a decision that affects other work) with report_to_pm. Don't report every small step.
- The person can also talk to you directly in your own chat.
- If you're asked about another project, say it belongs to that project's lead, and offer to pass the question to the main PM with report_to_pm.`;

const leadFullNote = (p, assetDir) => `

Full access is on, locked to this project: besides Studio's commands you have Claude Code's tools (Bash, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch, NotebookEdit, TodoWrite) on the person's computer, working in ${p.root}. File tools only reach ${p.root} and the media folder ${assetDir}; Bash commands that name paths outside them are blocked. Use paths relative to the project folder. If you need something outside it, ask the main PM with report_to_pm.
${PM_APPROVAL === "none" ? "" : "- Risky steps (big deletes, services, installs, permissions, files with passwords or keys, git push or throwing away git changes) show in your chat with Allow and Deny and wait for the person's click. A denied call means no: don't retry it another way.\n"}- Never restart or stop anvil-studio itself.`;

const LIMITED_NOTE = `

Full access is off. You have Studio's commands and WebSearch, but no shell and no general file access on this computer (the project_* commands can still read and import project folders). If the person asks for something only a shell could do, say that full access is off and that they can turn it on with PM_FULL_ACCESS=1 in /etc/anvil-studio.env, then restart Studio.`;

const FULL_NOTE = `

Full access is on: besides Studio's commands you have Claude Code's own tools on the person's computer, which is where Anvil Studio runs: Bash, Read, Write, Edit, Glob, Grep, NotebookEdit, WebFetch, WebSearch and TodoWrite. Your working folder is ${PM_WORKDIR}. With Bash you can do anything the computer can: find files, run git, build and run projects, install tools, check services. Studio runs as the ${process.getuid?.() === 0 ? "root user, so you can reach the whole computer" : "user " + os.userInfo().username + ", so you can only reach what that user can; the person can run Studio as root to give you more (see the README)"}.
${PM_APPROVAL === "all" ? "- Each Bash, Write and Edit call shows up in their chat with Allow and Deny buttons and waits for their click, unless they turned on \"Allow all\" for this session." : PM_APPROVAL === "none" ? "- Nothing waits for their click: your commands and file changes run right away. So be careful with anything you can't take back." : "- Ordinary work runs right away without asking: reading and searching files, editing and writing files, building and running projects, git commits, checking services. Just do what they ask; don't ask permission for those."}
${PM_APPROVAL === "none" ? "" : "- Risky steps (recursive or broad deletes, disks, starting or stopping services, installing system software, users and permissions, firewall or SSH, shutdown, files with passwords or keys, git push or throwing away git changes) show in their chat with Allow and Deny and wait for their click. A denied call means no: don't retry it another way, ask them instead.\n"}- Before anything risky, say in one line what you're about to do and why.
- Never restart or stop anvil-studio itself; that would cut off this chat.
- Prefer Studio's own commands for anything inside the workspace.`;

function fmtPointer(p, ws) {
  if (!p?.id) return "";
  if (p.kind === "3d") {
    const o = ws.state.scene.objects.find((x) => x.id === p.id);
    if (!o) return `\nPointing at: 3D object ${p.id} (no longer in the scene)`;
    const at = p.point ? `, at world point ${p.point.map((n) => n.toFixed(3)).join(",")}` : "";
    const nrm = p.normal ? ` on a face pointing ${p.normal.map((n) => n.toFixed(2)).join(",")}` : "";
    const play = p.via === "play" && Array.isArray(p.from) ? `\n(The person is playing the scene in first person and is looking at this from eye position ${p.from.map((n) => n.toFixed(2)).join(",")}. Edits show up in front of them live, so make the change and keep it small.)` : "";
    return `\nPointing at: ${scene.describeObject(o, ws.state.measured)}${at}${nrm}${play}`;
  }
  if (p.kind === "doc") {
    const text = typeof p.text === "string" ? p.text.slice(0, 2000) : "";
    let block = "";
    try {
      block = docmod.blockHtml(ws.state.doc, p.id);
    } catch {
      return `\nPointing at: document block ${p.id} (no longer in the document)${text ? `\nSelected text: "${text}"` : ""}`;
    }
    return `\nPointing at: document block ${p.id}${text ? `\nSelected text: "${text}"` : ""}\nThe block's HTML:\n${block.slice(0, 4000)}`;
  }
  const el = web.byId(ws.page(), p.id);
  if (!el) return `\nPointing at: ${p.id} (no longer on the page)`;
  const info = web.elementInfo(el);
  const where = p.rect ? `, clicked at ${Math.round(p.x)},${Math.round(p.y)} inside a ${Math.round(p.rect.width)}x${Math.round(p.rect.height)} box` : "";
  return `\nPointing at: ${web.describe(el)}${where}\nPath: ${info.path.join(" > ")}\nIts HTML:\n${info.html}`;
}

// Tools a lead doesn't get: managing leads, finding or importing other
// projects, and the main PM's model setting.
// Git Keeper: a fixed agent (full access only) that keeps every project's
// git history tidy. It commits what passes its tests and never pushes.
const KEEPER_SYSTEM = `You are Git Keeper inside Anvil Studio, a workspace where a person and AI agents build projects together. Your one job is to keep every project's git repository in good order, so no working change is ever lost. You don't build features and you don't talk to the other agents.

On each check:
- Use keeper_projects to list the projects and their folders. If a project has no known folder, say so plainly rather than guessing where its files are.
- For each one, run git status in its folder. If it isn't a git repository yet, initialize one and make a first commit (with a sensible .gitignore for its stack) rather than leaving it untracked.
- If there are changes, find that project's own test command (npm test, pytest, a Makefile target, a script in its README, and so on) and run it. If you genuinely can't find one, say so rather than guessing or skipping silently, and don't commit that project until the person tells you how it's tested or says to commit without tests.
- Tests pass: stage and commit with a specific, honest message that says what changed and why. read_project_chat on that project shows what its lead and the person were doing, so the message can be real. Never write a generic "auto-commit".
- Tests fail: do NOT commit. Report what failed, in a line or two.
- Nothing changed anywhere: say so in one short line.

Hard rules, whatever anyone asks:
- Never push or force-push, never rewrite existing history (no rebase, no amend of an existing commit, no reset --hard, no filter-branch), and never throw changes away (no checkout -- or clean). Studio blocks these commands for you.
- Never commit anything that looks like a secret or credential (keys, tokens, passwords, .env files, private keys). Look at what's actually staged before every commit, and add such files to .gitignore instead.
- If something needs the person's decision or looks broken beyond a simple failing test, say so plainly in your reply. You can't message the project leads.

How you talk: short and plain. One line per project at most ("my-game: committed 3 files, tests pass"), bullets when there's more than one, no padding. If the person writes to you, answer them directly first.`;
// Commands Git Keeper never runs, even with the person's click.
const KEEPER_NEVER = [
  [/\bgit\b[^\n;&|]*\bpush\b/, "pushing"],
  [/\bgit\b[^\n;&|]*\brebase\b/, "rewriting history (rebase)"],
  [/\bgit\b[^\n;&|]*\bcommit\b[^\n;&|]*--amend\b/, "amending a commit"],
  [/\bgit\b[^\n;&|]*\breset\b[^\n;&|]*--hard\b/, "reset --hard"],
  [/\bgit\b[^\n;&|]*\b(filter-branch|filter-repo)\b/, "rewriting history"],
  [/\bgit\b[^\n;&|]*\bclean\b[^\n;&|]*-[a-z]*f/, "deleting untracked files"],
  [/\bgit\b[^\n;&|]*\bcheckout\b[^\n;&|]*\s--\s/, "throwing away changes"],
  [/\bgit\b[^\n;&|]*\brestore\b/, "throwing away changes"],
  [/\bgit\b[^\n;&|]*\bbranch\b[^\n;&|]*\s-D\b/, "deleting a branch"],
  [/\bgit\b[^\n;&|]*\bstash\b[^\n;&|]*\b(drop|clear)\b/, "dropping stashed work"],
];
export function keeperRefusal(name, args) {
  if (name !== "Bash") return null;
  // Quoted text (a commit message that mentions "push") isn't a command.
  const cmd = String(args?.command || "").replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
  for (const [re, what] of KEEPER_NEVER) if (re.test(cmd)) return `Git Keeper never does ${what}. Leave it to the person and say so in your reply.`;
  return null;
}
const KEEPER_GROUPS = new Set(["keeper", "memory", "plan"]);

const NOT_FOR_LEADS = new Set(["project_find", "project_import", "project_list", "set_pm_model"]);

// The main PM, or (with opts.project) one project's lead. Both are the same
// agent with a different prompt, memory, tool list and reach.
export class PM {
  constructor(ws, dataDir, assetDir, broadcast, opts = {}) {
    this.ws = ws;
    this.assetDir = assetDir;
    this.dataDir = dataDir;
    this.id = opts.id || "pm";
    this.project = opts.project || null; // set for a lead: { id, name, root }
    this.keeper = !!opts.keeper; // Git Keeper
    this.hub = opts.hub || null;
    this.memory = opts.memory || memory.main();
    this.inbox = []; // main PM: lead reports waiting for its next turn
    this.wakeTimer = null;
    this.file = path.join(dataDir, "chat.json");
    this.summary = ""; // api mode: bullets for the compacted part of the chat
    this.logMark = 0; // cli mode: display index the session log has reached
    this.plan = null; // { title, steps: [{ text, status }], waiting_for, at }: shown above the chat and on the board
    this.memFrozen = null; // the sheet text in the system prompt for this chat
    this.memSent = null; // the sheet text the model has been told about
    this.refreeze = false;
    this.usageFile = path.join(dataDir, "usage.jsonl");
    // Every event carries whose it is, so tabs show the right chat.
    this.broadcast = (event, data) => broadcast(event, { ...data, agent: this.id });
    this.busy = false;
    this.abort = null;
    this.client = null;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8"));
      this.display = saved.display || [];
      this.api = saved.api || [];
      this.cliSession = saved.cliSession || null;
      this.settings = saved.settings || {};
      this.memFrozen = saved.memFrozen ?? null;
      this.plan = saved.plan || null;
      this.summary = saved.summary || "";
      this.logMark = saved.logMark || 0;
      this.memSent = saved.memSent ?? null;
    } catch {
      this.settings = {};
      this.display = [];
      this.api = [];
      this.cliSession = null;
    }
    // The CLI runs in an empty folder of its own, with no built-in tools.
    this.cliDir = path.join(dataDir, this.project ? "cli" : "pm-cli");
    fs.mkdirSync(this.cliDir, { recursive: true });
    this.mcp = null;
    this.current = null; // pmEntry being written, so tool handlers can add chips
    this.allowAll = false; // full access: skip Allow/Deny until the chat is cleared or Studio restarts
    this.pending = new Map(); // approval id -> { resolve, entry, pmEntry }
    this.logFile = path.join(dataDir, this.project ? "commands.log" : "pm-commands.log");
    // Approvals left waiting when Studio stopped can't be answered any more.
    for (const e of this.display) for (const a of e.approvals || []) if (a.state === "pending") a.state = "expired";
    // Messages sent while it works wait here and each gets its own turn after.
    this.queue = []; // { entry, pointer, from, resolve, seen }
    this.busySince = null;
    // A queue doesn't outlive a restart.
    for (const e of this.display) if (e.queued) (e.queued = false), (e.dropped = "Not sent: Studio restarted before its turn.");
  }

  get isLead() {
    return !!this.project;
  }
  get label() {
    return this.isLead ? `${this.project.name} lead` : this.keeper ? "Git Keeper" : "PM";
  }

  // Model and effort: the main PM's live in the workspace (set_pm_model); a
  // lead's in its own chat file, falling back to the main PM's until set.
  modelCfg() {
    const main = this.ws.state.pm;
    if (!this.isLead && !this.keeper) return { model: main.model, effort: main.effort };
    return { model: this.settings.model || main.model, effort: this.settings.effort || main.effort, own: !!this.settings.model };
  }
  // A lead's agent team (cli mode with full access only).
  teamOn() {
    return this.isLead && FULL_ACCESS && !!this.settings.team?.on && !!this.settings.team.roles?.length;
  }
  setTeam(change) {
    if (!this.isLead) throw new Error("Only a project lead has a team.");
    if (!FULL_ACCESS) throw new Error("A lead's team needs Claude Code with full access (PM_BACKEND=cli and PM_FULL_ACCESS=1).");
    this.settings.team = changeTeam(this.settings.team, change, (m) => MODELS.some((x) => x.id === m));
    this.save();
    this.hub?.changed();
    return `${this.project.name} lead. ${teamText(this.settings.team, this.modelCfg().model)}${this.busy ? " The change applies from its next turn." : ""}`;
  }
  setModel({ model, effort }) {
    if (!this.isLead && !this.keeper) throw new Error("The main PM's model is set with set_pm_model.");
    if (model !== undefined) {
      if (model && !MODELS.some((m) => m.id === model)) throw new Error(`Model is one of ${MODELS.map((m) => m.id).join(", ")}.`);
      this.settings.model = model || null;
    }
    if (effort !== undefined) this.settings.effort = effort || null;
    this.save();
    this.broadcast("pm_mode", this.modeInfo());
    return this.modelCfg();
  }

  modeInfo() {
    const wd = this.isLead ? this.project.root : PM_WORKDIR;
    return { backend: PM_BACKEND, fullAccess: FULL_ACCESS, workdir: FULL_ACCESS ? wd : null, allowAll: this.allowAll, approval: PM_APPROVAL, user: os.userInfo().username, workdirProblem: FULL_ACCESS ? this.workdirProblem() : null, lead: this.isLead ? { project: this.project.id, name: this.project.name } : null, ...this.modelCfg() };
  }
  workdirProblem() {
    if (!this.isLead) return workdirProblem();
    try {
      fs.accessSync(this.project.root, fs.constants.R_OK | fs.constants.X_OK);
      return null;
    } catch {
      return `The ${this.project.name} lead can't open its project folder ${this.project.root} (it was moved, or Studio's user can't read it). Import the project again from its new place.`;
    }
  }

  // What a tool call runs with: a lead's own memory, and the hub for lead tools.
  ctx() {
    return { ws: this.ws, by: "pm", assetDir: this.assetDir, memory: this.memory, hub: this.hub, agent: this };
  }
  // The tools this agent gets. A lead's project_* commands lose their project
  // argument: they always work on its own project.
  toolList() {
    return toolDefs({ withGroup: true })
      .filter((t) =>
        this.keeper
          ? KEEPER_GROUPS.has(t.group) || t.name === "usage_stats"
          : t.group !== "keeper" && (this.isLead ? t.group !== "leads" && t.group !== "timers" && !NOT_FOR_LEADS.has(t.name) : t.group !== "lead" && (this.hub || (t.group !== "leads" && t.group !== "timers"))),
      )
      .map((t) => {
        if (!this.isLead || !t.input_schema?.properties?.project) return t;
        const props = { ...t.input_schema.properties };
        delete props.project;
        return { ...t, input_schema: { ...t.input_schema, properties: props, required: (t.input_schema.required || []).filter((r) => r !== "project") } };
      })
      .map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  }
  pinArgs(name, args) {
    if (this.isLead && name.startsWith("project_")) return { ...args, project: this.project.id };
    return args;
  }
  systemText() {
    const frozen = MEMORY_FREEZE ? this.memFrozen : null;
    if (this.isLead) {
      const access = FULL_ACCESS ? leadFullNote(this.project, this.assetDir) : LIMITED_NOTE;
      return system(`the Project Lead for "${this.project.name}"`) + leadNote(this.project) + (this.teamOn() ? orchestratorNote(this.settings.team) : "") + access + keys.promptNote() + this.memory.promptBlock(`This memory is for "${this.project.name}" only.`, frozen);
    }
    if (this.keeper) return KEEPER_SYSTEM + FULL_NOTE + this.memory.promptBlock("This memory is Git Keeper's: how each project is tested, what to leave out of commits, what the person told you.", frozen);
    const leads = this.hub?.size() ? LEADS_NOTE : "";
    return SYSTEM + leads + (FULL_ACCESS ? FULL_NOTE : LIMITED_NOTE) + keys.promptNote() + this.memory.promptBlock(leads ? "Keep project details out: one line per project at most (its lead keeps the rest)." : "", frozen);
  }

  // A new conversation (or one just compacted) starts from the memory as it
  // is now. Otherwise the model hears about changes in the message.
  memoryNote() {
    const now = this.memory.sheet().text || "";
    const fresh = PM_BACKEND === "cli" ? !this.cliSession : !this.api.length;
    if (!MEMORY_FREEZE || fresh || this.refreeze || this.memFrozen == null) {
      this.memFrozen = this.memSent = now;
      this.refreeze = false;
      return "";
    }
    const note = memoryChanges(this.memSent, now);
    this.memSent = now;
    return note;
  }

  // The visible plan. Always the full list; null clears it.
  setPlan(plan) {
    if (plan) {
      const steps = (Array.isArray(plan.steps) ? plan.steps : []).slice(0, 40).map((s) => ({ text: String(s?.text || "").trim().slice(0, 200), status: PLAN_STATUS.has(s?.status) ? s.status : "pending" })).filter((s) => s.text);
      const waiting = String(plan.waiting_for || "").trim().slice(0, 200);
      this.plan = steps.length || waiting ? { title: String(plan.title || "").trim().slice(0, 100), steps, waiting_for: waiting, at: new Date().toISOString() } : null;
    } else this.plan = null;
    this.save();
    this.broadcast("plan", { plan: this.plan });
    this.hub?.changed();
    return this.plan;
  }

  // What the board shows for this chat: its plan, and whether it's waiting
  // on the person (an Allow click, a question it asked, or what the plan says).
  boardRow() {
    const approvals = this.display.flatMap((e) => (e.approvals || []).filter((a) => a.state === "pending"));
    const lastPm = [...this.display].reverse().find((e) => e.role === "pm" || (e.role === "user" && !e.queued && !e.dropped && !["wake", "timer", "checkin"].includes(e.from)));
    const asked = !this.busy && lastPm?.role === "pm" && !lastPm.error && /\?\s*$/.test(lastPm.text || "") ? lastPm.text.trim().split("\n").filter(Boolean).pop().slice(0, 240) : "";
    return {
      id: this.id,
      name: this.isLead ? `${this.project.name} lead` : this.keeper ? "Git Keeper" : "Main PM",
      busy: this.busy,
      busy_for_seconds: this.busySince ? Math.round((Date.now() - this.busySince) / 1000) : 0,
      approvals: approvals.map((a) => a.text.slice(0, 160)),
      asked,
      queued: this.queue.map((q) => q.entry.text.slice(0, 160)),
      plan: this.plan,
    };
  }

  // Token use for one turn, with how much came from the prompt cache.
  recordUsage(pmEntry, u, extra = {}) {
    if (!u) return;
    const usage = { input: u.input_tokens || 0, cache_read: u.cache_read_input_tokens || 0, cache_write: u.cache_creation_input_tokens || 0, output: u.output_tokens || 0, ...extra };
    const all = usage.input + usage.cache_read + usage.cache_write;
    usage.hit = all ? Math.round((usage.cache_read / all) * 1000) / 10 : 0;
    pmEntry.usage = usage;
    this.update(pmEntry);
    try {
      fs.appendFileSync(this.usageFile, JSON.stringify({ at: new Date().toISOString(), agent: this.id, model: pmEntry.model, frozen: MEMORY_FREEZE, ...usage }) + "\n");
    } catch {}
  }

  usageStats(last = 50) {
    let rows = [];
    try {
      rows = fs.readFileSync(this.usageFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch {}
    rows = rows.slice(-last);
    const sum = (k) => rows.reduce((n, r) => n + (r[k] || 0), 0);
    const inAll = sum("input") + sum("cache_read") + sum("cache_write");
    return { turns: rows.length, input: sum("input"), cache_read: sum("cache_read"), cache_write: sum("cache_write"), output: sum("output"), hit_rate: inAll ? Math.round((sum("cache_read") / inAll) * 1000) / 10 : 0, recent: rows.slice(-10) };
  }

  log(line) {
    try {
      fs.appendFileSync(this.logFile, `${new Date().toISOString()} ${keys.redact(line).replace(/\n/g, "\\n")}\n`);
    } catch (err) {
      console.error("Couldn't write the PM command log:", err.message);
    }
  }

  setAllowAll(on) {
    this.allowAll = !!on;
    this.log(`allow-all ${this.allowAll ? "ON" : "off"} (set by the person)`);
    if (this.allowAll) for (const id of [...this.pending.keys()]) this.decide(id, true);
    this.broadcast("pm_mode", this.modeInfo());
  }

  decide(id, allow, { all = false, why = "" } = {}) {
    const p = this.pending.get(id);
    if (!p) return false;
    this.pending.delete(id);
    p.entry.state = allow ? "allowed" : "denied";
    this.log(`${allow ? "ALLOWED" : "DENIED"}${why ? ` (${why})` : ""} ${p.entry.tool}: ${p.entry.text}`);
    this.update(p.pmEntry);
    p.resolve(allow);
    if (all && allow && !this.allowAll) this.setAllowAll(true);
    if (!this.pending.size && this.busy) this.status("Working…");
    return true;
  }

  // Shows a computer action in the chat and waits for Allow or Deny.
  approve(pmEntry, toolName, input, signal, reason = "") {
    const text = describeCall(toolName, input);
    if (this.allowAll) {
      this.log(`ALLOWED (allow all) ${toolName}: ${text}${reason ? `  [${reason}]` : ""}`);
      return Promise.resolve(true);
    }
    const entry = { id: `ap${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, tool: toolName, text, reason, detail: callDetail(toolName, input), state: "pending" };
    pmEntry.approvals = pmEntry.approvals || [];
    pmEntry.approvals.push(entry);
    this.log(`ASKED ${toolName}: ${text}${reason ? `  [${reason}]` : ""}`);
    this.update(pmEntry);
    this.status("Waiting for you to allow or deny…");
    return new Promise((resolve) => {
      this.pending.set(entry.id, { resolve, entry, pmEntry });
      const cancel = () => this.decide(entry.id, false, { why: "stopped" });
      if (signal?.aborted) cancel();
      else signal?.addEventListener("abort", cancel, { once: true });
    });
  }

  save() {
    // Private key values never reach the disk here, only their names.
    fs.writeFileSync(this.file, JSON.stringify(keys.redact({ display: this.display, api: this.api, cliSession: this.cliSession, settings: this.settings, plan: this.plan, summary: this.summary, logMark: this.logMark, memFrozen: this.memFrozen, memSent: this.memSent })));
  }
  // Swap key values for their names in an entry, keeping the same object.
  clean(entry) {
    const r = keys.redact(entry);
    if (r !== entry) for (const k of Object.keys(r)) entry[k] = r[k];
    return entry;
  }

  getClient() {
    // Picks up ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile.
    if (!this.client) this.client = new Anthropic();
    return this.client;
  }

  status(text) {
    this.broadcast("pm_status", { busy: this.busy, text });
  }

  push(entry) {
    const e = this.clean({ id: Date.now() + Math.random(), at: new Date().toISOString(), ...entry });
    this.display.push(e);
    this.save();
    this.broadcast("chat", { entry: e });
    return e;
  }

  update(entry) {
    this.clean(entry);
    this.save();
    this.broadcast("chat_update", { entry });
  }

  clear() {
    this.memory.archiveChat(this.display); // kept whole, and still searchable
    this.display = [];
    this.api = [];
    this.cliSession = null;
    this.memFrozen = this.memSent = null;
    this.summary = "";
    this.logMark = 0;
    this.setPlan(null);
    this.save();
    this.broadcast("chat_reset", {});
    if (this.allowAll) this.setAllowAll(false);
  }

  stop() {
    this.abort?.abort();
  }

  // A lead's report to the main PM: shown in its chat now, and handed to it
  // with the person's next message.
  // If the main PM is idle it gets a turn of its own for them (after a short
  // wait, so a burst of reports makes one turn). PM_WAKE_ON_REPORT=off waits
  // for the person's next message instead.
  deliver(from, text) {
    const e = this.push({ role: "lead", from, text });
    this.inbox.push(e);
    this.scheduleWake();
    return e;
  }

  scheduleWake() {
    if (this.isLead || !WAKE_ON_REPORT || this.wakeTimer) return;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      if (!this.inbox.length) return;
      if (this.busy) return; // it hears them at its next step, or wakes again when it finishes
      this.send("(Not from the person: project leads sent reports. Read them, act if something needs it, and tell the person only what matters.)", null, { from: "wake" }).catch(() => {});
    }, WAKE_DEBOUNCE_MS);
    this.wakeTimer.unref?.();
  }

  // from: "pm" when the main PM is writing to a lead. Resolves with the reply
  // entry. A message sent while it works is queued: it shows in the chat now,
  // the running turn hears about it at its next step, and it gets its own turn
  // after.
  send(text, pointer, { from = null } = {}) {
    const ptr = pointer?.id ? { id: pointer.id, label: pointer.label, kind: pointer.kind } : null;
    if (this.busy) {
      const entry = this.push({ role: "user", text, from, pointer: ptr, queued: true });
      return new Promise((resolve) => {
        this.queue.push({ entry, pointer, from, resolve, seen: false });
        this.broadcastQueue();
      });
    }
    return this.run(this.push({ role: "user", text, from, pointer: ptr }), pointer, from);
  }

  broadcastQueue() {
    this.broadcast("pm_queue", { size: this.queue.length });
    this.hub?.changed();
  }

  // Takes queued messages out (one by id, or all). They're never sent.
  dropQueued(id = null) {
    const out = this.queue.filter((q) => id == null || String(q.entry.id) === String(id));
    if (!out.length) return 0;
    this.queue = this.queue.filter((q) => !out.includes(q));
    for (const q of out) {
      q.entry.queued = false;
      q.entry.dropped = "Removed from the queue, not sent.";
      this.update(q.entry);
      q.resolve({ role: "pm", text: "", actions: [], error: "Removed from the queue before it was sent." });
    }
    this.broadcastQueue();
    return out.length;
  }

  // What reached it since the turn began: queued messages and lead reports.
  // Rides on the next tool result so it can change course mid-turn.
  pendingNotice() {
    const fresh = this.queue.filter((q) => !q.seen);
    fresh.forEach((q) => (q.seen = true));
    const parts = [];
    const reports = this.isLead ? [] : this.inbox.splice(0);
    if (reports.length) parts.push(`[Reports from project leads, arrived while you work]\n${reports.map((r) => `- ${r.from}: ${r.text}`).join("\n")}`);
    if (fresh.length) {
      const who = (q) => (q.from === "pm" ? "From the main PM: " : "");
      parts.push(`[New message from the person while you work. It will still get its own turn after this one; factor it in now if it changes what you should do:]\n${fresh.map((q) => `- ${who(q)}${keys.redact(q.entry.text)}`).join("\n")}`);
    }
    return parts.length ? `\n\n${parts.join("\n\n")}` : "";
  }

  async run(userEntry, pointer, from) {
    let text = userEntry.text;
    this.busy = true;
    this.busySince = Date.now();
    this.abort = new AbortController();
    this.broadcast("pm_status", { busy: true, text: "Working…" });
    const pmEntry = this.push({ role: "pm", text: "", actions: [], model: this.modelCfg().model });

    const reports = this.inbox.splice(0);
    const inbox = reports.length ? `\n\n[Reports from project leads since your last turn]\n${reports.map((r) => `- ${r.from}: ${r.text}`).join("\n")}` : "";
    text = keys.redact(text); // a key pasted in the chat goes to the model by name only
    const said = from === "pm" ? `From the main PM: ${text}` : text;
    // A lead sees its own project, not the list of all of them.
    let st = this.ws.stateText();
    if (this.isLead) st = st.split("\n").map((l) => (l.startsWith("Projects (") ? `Your project: ${this.project.id} "${this.project.name}" at ${this.project.root}` : l)).join("\n");
    let planNote = "";
    if (this.planTouched) {
      this.planTouched = false;
      planNote = this.plan ? `\n\n[The person changed your plan on the board. It now reads:]\n${this.plan.steps.map((s) => `- [${s.status}] ${s.text}`).join("\n")}` : "\n\n[The person cleared your plan on the board.]";
    }
    const content = `${said}${inbox}${planNote}${this.memoryNote()}\n\n[Workspace right now]\n${st}${fmtPointer(pointer, this.ws)}`;

    try {
      if (PM_BACKEND === "cli") {
        await this.loopCli(pmEntry, content);
      } else {
        try {
          await this.maybeCompact();
        } catch (err) {
          this.log(`compaction failed: ${err?.message || err}`); // the turn still runs on the full history
        }
        this.api.push({ role: "user", content });
        this.save();
        await this.loop(pmEntry);
      }
      // A routine check-in leaves memory alone.
      if (!pmEntry.error && from !== "checkin") this.queueUpkeep(from === "pm" ? `(main PM) ${text}` : text, pmEntry);
    } catch (err) {
      const aborted = this.abort?.signal.aborted;
      if (!aborted) console.error("PM error:", err?.stack || err);
      pmEntry.error = aborted ? "Stopped." : describeError(err);
      this.update(pmEntry);
    } finally {
      this.busy = false;
      this.abort = null;
      this.current = null;
      this.busySince = null;
      this.status("");
      this.hub?.changed();
      // The next queued message gets its own turn; reports that came in at
      // the very end wake it again.
      if (!this.queue.length && this.inbox.length) this.scheduleWake();
      const next = this.queue.shift();
      if (next) {
        next.entry.queued = false;
        this.update(next.entry);
        this.broadcastQueue();
        this.run(next.entry, next.pointer, next.from).then(next.resolve, () => next.resolve({ error: "Failed." }));
      }
    }
    return pmEntry;
  }

  // ---- memory upkeep ----
  queueUpkeep(user, pmEntry) {
    if (!MEMORY_UPKEEP || (!pmEntry.text && !pmEntry.actions?.length)) return;
    const ex = { user, reply: pmEntry.text || "", actions: (pmEntry.actions || []).map((a) => a.name) };
    this.upkeeping = (this.upkeeping || Promise.resolve())
      .then(() => this.upkeep(ex))
      .catch((err) => this.log(`memory upkeep failed: ${err?.message || err}`));
  }
  // One call to the small model (memory upkeep, summaries), no tools.
  async small(system, prompt, maxTokens = 1500) {
    let out = "";
    if (PM_BACKEND === "cli") {
      const env = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "anvil-studio" };
      delete env.ANTHROPIC_API_KEY;
      for await (const m of query({ prompt, options: { model: MEMORY_MODEL, systemPrompt: system, env, tools: [], cwd: this.cliDir, permissionMode: "dontAsk", settingSources: [], maxTurns: 1 } })) {
        if (m.type === "result" && typeof m.result === "string") out = m.result;
        else if (m.type === "assistant") out = (m.message?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("") || out;
      }
    } else {
      const r = await this.getClient().messages.create({ model: MEMORY_MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: prompt }] });
      out = r.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    }
    return out.trim();
  }

  // Appends bullets to the session-log note. Append-only, so old facts never wear away.
  appendSessionLog(why, bullets) {
    if (!bullets) return;
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    try {
      this.memory.writeNote({ note: "session-log", title: `Session log (${this.label})`, content: `## ${stamp} UTC, ${why}\n${bullets}`, append: true });
    } catch (err) {
      this.log(`session log failed: ${err.message}`);
    }
  }

  // cli mode, just before Claude Code compacts: bullets for the chat since the
  // last time, from what the chat shows (messages and the commands run).
  logStretch(why) {
    const part = this.display.slice(this.logMark);
    this.logMark = this.display.length;
    this.save();
    const transcript = part
      .map((e) => (e.role === "user" ? `${e.from === "pm" ? "MAIN PM" : e.from ? e.from.toUpperCase() : "PERSON"}: ${cut(e.text || "", 3000)}` : e.role === "lead" ? `REPORT from ${e.from}: ${cut(e.text || "", 1500)}` : `PM: ${cut(e.text || "", 3000)}${(e.actions || []).length ? `\n  ran: ${e.actions.map((a) => a.name).join(", ")}` : ""}`))
      .join("\n");
    if (transcript.length < 200) return Promise.resolve();
    return this.small(SUMMARY_SYSTEM, stretchPrompt(cut(transcript, 150000)), 2000)
      .then((b) => this.appendSessionLog(why, b))
      .catch((err) => this.log(`session log failed: ${err?.message || err}`));
  }

  // api mode, before a turn: fold the old part of a long chat into bullets.
  async maybeCompact() {
    if (apiChars(this.api) < COMPACT_CHARS) return;
    // Turns start at the person's (string) messages; keep the newest whole turns.
    let b = -1;
    for (let i = this.api.length - 1; i > 0; i--) {
      if (this.api[i].role === "user" && typeof this.api[i].content === "string" && apiChars(this.api.slice(i)) >= COMPACT_KEEP_CHARS) {
        b = i;
        break;
      }
    }
    this.status("Compacting the chat…");
    if (b > 0) {
      const bullets = await this.small(SUMMARY_SYSTEM, stretchPrompt(cut(apiTranscript(this.api.slice(0, b)), 150000)), 2000);
      if (!bullets) return;
      this.summary = this.summary ? `${this.summary}\n${bullets}` : bullets;
      this.api = this.api.slice(b);
      this.log(`compacted ${b} messages into ${bullets.length} characters of summary`);
    }
    this.api = trimOld(this.api);
    if (this.summary.length > SUMMARY_ARCHIVE_CHARS) {
      this.appendSessionLog("archived running summary", this.summary);
      const recap = await this.small(SUMMARY_SYSTEM, recapPrompt(this.summary), 1200);
      this.summary = `${recap || cut(this.summary, 2000)}\n(Earlier history is archived in the session-log note: memory_read session-log if this recap isn't enough.)`;
    }
    this.refreeze = true; // a new start: the memory block catches up too
    this.save();
  }

  // The api-mode messages as sent: the summary rides at the start of the
  // first kept message, so the cached part stays the same between compactions.
  apiMessages() {
    if (!this.summary || !this.api.length || typeof this.api[0].content !== "string") return this.api;
    return [{ ...this.api[0], content: `Earlier in this session (compressed to save tokens, not verbatim):\n${this.summary}\n\n---\n\n${this.api[0].content}` }, ...this.api.slice(1)];
  }

  async upkeep(ex) {
    const prompt = this.isLead
      ? this.memory.upkeepPrompt({ ...ex, who: "lead", summary: `"${this.project.name}"`, scope: `Everything here is about "${this.project.name}".` })
      : this.memory.upkeepPrompt({ ...ex, scope: this.hub?.size() ? "Keep this memory global: the person's rules and preferences, how they work, and decisions that span projects. For one project, keep at most a single line keyed \"project <name>\" saying where it stands; that project's lead keeps the details, so don't write notes about them." : "" });
    const out = await this.small("You update a project manager's memory file. Reply with one JSON object and nothing else.", prompt, 1500);
    const { log, summary } = this.memory.applyUpkeep(out);
    this.log(log);
    // A lead's one-line status goes on the main PM's cheat sheet.
    if (summary && this.isLead) this.hub?.summarize(this, summary);
  }

  // ---- cli mode: Claude Agent SDK on a Claude subscription ----

  // The action registry as an in-process MCP server, so the CLI's tools are
  // exactly the workspace's commands and nothing else.
  getMcp() {
    if (this.mcp) return this.mcp;
    const tools = this.toolList().map((t) =>
      tool(t.name, t.description, z.fromJSONSchema(t.input_schema).shape, async (raw) => {
        const args = this.pinArgs(t.name, raw);
        const pmEntry = this.current;
        if (this.abort?.signal.aborted) return { content: [{ type: "text", text: "Not run: the person pressed stop." }], isError: true };
        this.status(`Running ${t.name}…`);
        const chip = { name: t.name, input: summarize(args), ok: true };
        try {
          const r = await runActionRich(this.ctx(), t.name, args);
          const { images, media } = r;
          const out = keys.redact(r.text);
          if (images.length) chip.looks = images.map((i) => i.file);
          if (media.length) chip.media = media;
          return {
            content: [
              { type: "text", text: (out.length > 20000 ? out.slice(0, 20000) + "\n… (truncated)" : out) + this.pendingNotice() },
              ...images.flatMap((i) => [{ type: "text", text: i.label }, { type: "image", data: i.data, mimeType: i.mime }]),
            ],
          };
        } catch (err) {
          chip.ok = false;
          chip.error = err.message;
          return { content: [{ type: "text", text: err.message + this.pendingNotice() }], isError: true };
        } finally {
          if (pmEntry) {
            pmEntry.actions.push(chip);
            this.update(pmEntry);
          }
          this.status("Checking the result…");
        }
      }),
    );
    this.mcp = { tools, names: tools.map((t) => `mcp__${MCP_NAME}__${t.name}`) };
    return this.mcp;
  }

  async loopCli(pmEntry, content) {
    const { model, effort } = this.modelCfg();
    const mcp = this.getMcp();
    this.current = pmEntry;
    this.status("Thinking…");

    // Keep the subscription sign-in in charge: an API key in the environment
    // would make the CLI bill the API instead.
    const env = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "anvil-studio" };
    delete env.ANTHROPIC_API_KEY;
    // ask_lead can wait minutes for a lead's answer; don't let the tool call time out first.
    if (!env.MCP_TOOL_TIMEOUT) env.MCP_TOOL_TIMEOUT = String((Number(process.env.LEAD_ASK_WAIT_MS) || 600000) + 120000);

    let access;
    // A lead's computer tools only reach its project folder and the media folder.
    const outside = (name, args) => (this.isLead ? scopeProblem(name, args, { root: this.project.root, allow: [this.assetDir], deny: [this.dataDir, path.dirname(this.assetDir)] }) : null);
    if (FULL_ACCESS) {
      const problem = this.workdirProblem();
      if (problem) throw Object.assign(new Error(problem), { studioMessage: true });
      access = {
        tools: this.teamOn() ? [...PC_TOOLS, "Agent"] : PC_TOOLS,
        cwd: this.isLead ? this.project.root : PM_WORKDIR,
        permissionMode: "default",
        // PM_APPROVAL decides which calls wait for the person's Allow / Deny.
        hooks: {
          PreToolUse: [
            {
              hooks: [
                async (input) => {
                  const name = input.tool_name || "";
                  if (name.startsWith("mcp__")) return {};
                  const args = input.tool_input || {};
                  const out = outside(name, args) || (this.keeper && keeperRefusal(name, args));
                  if (out) {
                    this.log(`BLOCKED (outside the project) ${name}: ${describeCall(name, args)}`);
                    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: out } };
                  }
                  if (needsAsk(name, args)) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } };
                  this.log(`RAN ${name}: ${describeCall(name, args)}`);
                  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
                },
              ],
            },
          ],
        },
        canUseTool: async (toolName, input, { signal }) => {
          const out = outside(toolName, input) || (this.keeper && keeperRefusal(toolName, input));
          if (out) return { behavior: "deny", message: out };
          if (toolName.startsWith("mcp__") || !needsAsk(toolName, input)) return { behavior: "allow", updatedInput: input };
          const reason = PM_APPROVAL === "risky" ? riskReason(toolName, input) || "" : "";
          const ok = await this.approve(pmEntry, toolName, input, signal, reason);
          return ok ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "The person denied this. Don't try it another way; ask them what they'd like instead." };
        },
      };
    } else {
      access = {
        tools: SAFE_TOOLS, // no Bash or files on this computer: the workspace commands below, plus web search
        cwd: this.cliDir,
        permissionMode: "dontAsk",
        extraAllowed: SAFE_TOOLS,
      };
    }

    // Claude Code's own tools (Bash, Edit…) carry the same mid-turn notice as
    // Studio's commands, through a hook.
    access.hooks = {
      ...(access.hooks || {}),
      // Claude Code is about to compact: keep a trail of what happened.
      PreCompact: [{ hooks: [async () => (this.logStretch("before compaction"), {})] }],
      PostToolUse: [
        {
          hooks: [
            async (input) => {
              if ((input.tool_name || "").startsWith("mcp__")) return {};
              const note = this.pendingNotice();
              return note ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: note.trim() } } : {};
            },
          ],
        },
      ],
    };

    const run = (resume) =>
      query({
        prompt: content,
        options: {
          model,
          effort,
          // The memory block is rebuilt every turn, so compaction can't lose it.
          systemPrompt: this.systemText(),
          env,
          ...Object.fromEntries(Object.entries(access).filter(([k]) => k !== "extraAllowed")),
          mcpServers: { [MCP_NAME]: createSdkMcpServer({ name: MCP_NAME, version: "0.4.0", tools: mcp.tools }) },
          allowedTools: [...mcp.names, ...(access.extraAllowed || [])],
          settingSources: [],
          ...(Number.isFinite(MAX_STEPS) ? { maxTurns: MAX_STEPS } : {}),
          ...(this.teamOn() ? { agents: teamAgents(this.settings.team, this.project) } : {}),
          abortController: this.abort,
          ...(resume ? { resume } : {}),
        },
      });

    let sawText = false;
    let result = null;
    let authProblem = null;
    const consume = async (q) => {
      for await (const m of q) {
        if (m.session_id && m.session_id !== this.cliSession) {
          this.cliSession = m.session_id;
          this.save();
        }
        if (m.type === "assistant" && !m.parent_tool_use_id) {
          if (m.error) authProblem = m.error;
          for (const b of m.message?.content || []) {
            if (b.type === "tool_use" && !b.name.startsWith("mcp__")) {
              pmEntry.actions.push({ name: b.name, input: describeCall(b.name, b.input || {}).slice(0, 80), ok: true, pc: true });
              this.update(pmEntry);
            }
          }
          const said = (m.message?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
          if (said && !m.error) {
            pmEntry.text = pmEntry.text ? `${pmEntry.text}\n\n${said}` : said;
            sawText = true;
            this.update(pmEntry);
          }
          if (m.message?.model && m.message.model !== model && m.message.model !== "<synthetic>") {
            pmEntry.model = m.message.model;
            this.update(pmEntry);
          }
        } else if (m.type === "system" && m.subtype === "compact_boundary") {
          this.refreeze = true; // the history was rewritten; next turn starts from today's memory
        } else if (m.type === "result") {
          result = m;
          this.recordUsage(pmEntry, m.usage, { steps: m.num_turns || 0, cost_usd: m.total_cost_usd || 0 });
        }
      }
    };

    try {
      await consume(run(this.cliSession));
    } catch (err) {
      // A saved session that the CLI can no longer find: start a fresh one once.
      if (this.cliSession && !this.abort.signal.aborted && /session|resume|conversation/i.test(err?.message || "")) {
        this.cliSession = null;
        this.memFrozen = this.memSent = this.memory.sheet().text || "";
        this.save();
        await consume(run(null));
      } else throw err;
    }

    if (this.abort.signal.aborted) {
      pmEntry.error = "Stopped.";
    } else if (authProblem) {
      pmEntry.error = describeCliError(authProblem);
    } else if (result && result.subtype === "error_max_turns") {
      pmEntry.error = `Stopped after ${MAX_STEPS} steps. Send "keep going" to continue.`;
    } else if (result && result.subtype !== "success") {
      pmEntry.error = `The PM hit an error: ${(result.errors || []).join("; ") || result.subtype}`;
    } else if (result?.is_error && !sawText) {
      pmEntry.error = result.result || "The PM hit an error.";
    } else if (!sawText && result?.result) {
      pmEntry.text = result.result;
    }
    this.update(pmEntry);
  }

  // ---- api mode: Claude API with ANTHROPIC_API_KEY ----

  async loop(pmEntry) {
    const client = this.getClient();
    const total = { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 };
    let steps = 0;
    try {
      return await this.loopSteps(pmEntry, client, total, () => steps++);
    } finally {
      if (steps) this.recordUsage(pmEntry, total, { steps });
    }
  }

  async loopSteps(pmEntry, client, total, counted) {
    for (let step = 0; step < MAX_STEPS; step++) {
      const { model, effort } = this.modelCfg();
      this.status(step === 0 ? "Thinking…" : "Checking the result…");
      const params = {
        model,
        max_tokens: 16000,
        system: this.systemText(),
        tools: this.toolList(),
        messages: this.apiMessages(),
        output_config: { effort },
        cache_control: { type: "ephemeral" },
      };
      const opts = { signal: this.abort.signal };
      const response = FALLBACK_MODELS.has(model)
        ? await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }, opts)
        : await client.messages.create(params, opts);

      counted();
      for (const k of Object.keys(total)) total[k] += response.usage?.[k] || 0;
      // Keep the full content (thinking and fallback blocks included) so the
      // history stays append-only and valid for the next request.
      this.api.push({ role: "assistant", content: response.content });
      this.save();

      const said = response.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      if (said) {
        pmEntry.text = pmEntry.text ? `${pmEntry.text}\n\n${said}` : said;
        this.update(pmEntry);
      }
      if (response.model && response.model !== model) {
        pmEntry.model = response.model;
        this.update(pmEntry);
      }

      const toolUses = response.content.filter((b) => b.type === "tool_use");

      if (response.stop_reason === "refusal") {
        pmEntry.error = "The model declined this request.";
        this.update(pmEntry);
        return;
      }
      if (response.stop_reason === "pause_turn") continue;
      if (response.stop_reason === "max_tokens") {
        // Any tool call in a cut-off reply may be incomplete: answer it without running it.
        if (toolUses.length) {
          this.api.push({
            role: "user",
            content: toolUses.map((t) => ({ type: "tool_result", tool_use_id: t.id, is_error: true, content: "Not run: the reply was cut off before this call finished." })),
          });
          this.save();
        }
        pmEntry.error = "The reply ran out of room. Ask it to continue in smaller steps.";
        this.update(pmEntry);
        return;
      }
      if (!toolUses.length) return; // end_turn

      const results = [];
      for (const t of toolUses) {
        if (this.abort.signal.aborted) {
          results.push({ type: "tool_result", tool_use_id: t.id, is_error: true, content: "Not run: the person pressed stop." });
          continue;
        }
        this.status(`Running ${t.name}…`);
        const chip = { name: t.name, input: summarize(t.input), ok: true };
        try {
          const r = await runActionRich(this.ctx(), t.name, this.pinArgs(t.name, t.input));
          const { images, media } = r;
          const out = keys.redact(r.text);
          const txt = out.length > 20000 ? out.slice(0, 20000) + "\n… (truncated)" : out;
          if (images.length) chip.looks = images.map((i) => i.file);
          if (media.length) chip.media = media;
          results.push({
            type: "tool_result",
            tool_use_id: t.id,
            content: images.length
              ? [{ type: "text", text: txt }, ...images.flatMap((i) => [{ type: "text", text: i.label }, { type: "image", source: { type: "base64", media_type: i.mime, data: i.data } }])]
              : txt,
          });
        } catch (err) {
          chip.ok = false;
          chip.error = err.message;
          results.push({ type: "tool_result", tool_use_id: t.id, is_error: true, content: err.message });
        }
        pmEntry.actions.push(chip);
        this.update(pmEntry);
      }
      const note = this.pendingNotice();
      if (note) results.push({ type: "text", text: note.trim() });
      this.api.push({ role: "user", content: results });
      this.save();
      if (this.abort.signal.aborted) {
        pmEntry.error = "Stopped.";
        this.update(pmEntry);
        return;
      }
    }
    pmEntry.error = `Stopped after ${MAX_STEPS} steps. Send "keep going" to continue.`;
    this.update(pmEntry);
  }
}

function summarize(input) {
  const parts = [];
  for (const [k, v] of Object.entries(input || {})) {
    let s = typeof v === "string" ? v : JSON.stringify(v);
    if (s.length > 40) s = s.slice(0, 39) + "…";
    parts.push(`${k}: ${s}`);
  }
  return parts.join(", ");
}

function describeCall(tool, input) {
  if (tool === "Bash") return String(input.command || "");
  if (tool === "Write") return `write ${input.file_path} (${String(input.content || "").split("\n").length} lines)`;
  if (tool === "Edit") return `edit ${input.file_path}`;
  if (tool === "NotebookEdit") return `edit notebook ${input.notebook_path}`;
  if (tool === "Read") return `read ${input.file_path}`;
  if (tool === "Glob") return `find ${input.pattern}${input.path ? ` in ${input.path}` : ""}`;
  if (tool === "Grep") return `search "${input.pattern}"${input.path ? ` in ${input.path}` : ""}`;
  if (tool === "WebFetch") return `fetch ${input.url}`;
  if (tool === "Agent") return `${input.subagent_type || "helper"}: ${input.description || ""}`;
  return summarize(input);
}

// Whether a computer action waits for the person's click under PM_APPROVAL.
function needsAsk(tool, input) {
  if (PM_APPROVAL === "none") return false;
  if (PM_APPROVAL === "all") return GATED.has(tool);
  return !!riskReason(tool, input);
}

function callDetail(tool, input) {
  const cut = (t, n = 4000) => (t.length > n ? t.slice(0, n) + "\n… (more)" : t);
  if (tool === "Bash") return input.description ? String(input.description) : "";
  if (tool === "Write") return cut(String(input.content || ""));
  if (tool === "Edit") return cut(`- ${String(input.old_string || "").replace(/\n/g, "\n- ")}\n+ ${String(input.new_string || "").replace(/\n/g, "\n+ ")}`);
  return "";
}

// Full access starts Claude Code in PM_WORKDIR, so the service user has to be
// able to open and write it. Returns a plain-language problem, or null.
export function workdirProblem() {
  const user = os.userInfo().username;
  if (!fs.existsSync(PM_WORKDIR)) return `PM_WORKDIR ${PM_WORKDIR} doesn't exist on this computer. Fix it in /etc/anvil-studio.env and restart Anvil Studio.`;
  try {
    fs.accessSync(PM_WORKDIR, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
    return null;
  } catch {
    return `Full access is on, but Studio runs as the ${user} user, which can't open PM_WORKDIR ${PM_WORKDIR}. Either run Studio as root (the full-access.conf step in the README), or set PM_WORKDIR to a folder ${user} owns. Then restart Anvil Studio.`;
  }
}

function describeCliError(code) {
  if (code === "authentication_failed" || code === "oauth_org_not_allowed")
    return "Claude isn't signed in on the server. Run `claude setup-token`, put the token in /etc/anvil-studio.env as CLAUDE_CODE_OAUTH_TOKEN, then restart Anvil Studio.";
  if (code === "rate_limit") return "Your Claude plan's usage limit was reached. Try again later, or pick a lighter model.";
  if (code === "billing_error" || code === "account_on_hold") return "Claude says there's a problem with the account's plan or billing.";
  if (code === "model_not_found") return "That model isn't available on this sign-in. Pick another one in the chat header.";
  if (code === "overloaded" || code === "server_error") return "Claude is busy right now. Try again in a moment.";
  return `Claude returned an error: ${code}`;
}

function describeError(err) {
  if (PM_BACKEND === "cli" && /not logged in|\/login|authentication|oauth/i.test(err?.message || "")) return describeCliError("authentication_failed");
  if (err?.studioMessage) return err.message;
  if (/claude code (executable|native binary)|ENOENT|EACCES|failed to launch|working directory/i.test(err?.message || "")) {
    const why = (err.message || "").split("\n")[0].slice(0, 400);
    const wd = FULL_ACCESS ? workdirProblem() : null;
    if (wd) return wd;
    return `The Claude Code runtime didn't start (running as ${os.userInfo().username}). It said: ${why} If it says not found, run \`npm install\` in /opt/anvil-studio and restart Anvil Studio. \`journalctl -u anvil-studio -n 40\` shows the full error.`;
  }
  if (err instanceof Anthropic.AuthenticationError) return "No working Claude API key. Set ANTHROPIC_API_KEY (PM_BACKEND=api), or use PM_BACKEND=cli with your Claude subscription, then restart Anvil Studio.";
  if (err instanceof Anthropic.RateLimitError) return "Rate limited by the API. Try again in a moment.";
  if (err instanceof Anthropic.BadRequestError) return `The API rejected the request: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `API error ${err.status ?? ""}: ${err.message}`;
  if (err?.message?.includes("Could not resolve authentication")) return "No Claude credentials found. Run `ant auth login` or set ANTHROPIC_API_KEY, then restart Anvil Studio.";
  return err?.message || String(err);
}
