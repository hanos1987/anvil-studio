# Anvil Studio

> **Anvil Studio has moved into Anvil.** Studio's modes (Doc, Web, Image, 3D and more) are now part of Anvil: https://github.com/hanos1987/anvil. This repository is archived and no longer updated.

An AI-driven multimedia workspace in your browser. You and the Project Manager (PM), a Claude-powered agent docked on the right, build documents, web pages, images and 3D scenes side by side. Every button is a named command that both you and the PM can call, so the PM can do anything you can.

> **Early and experimental.** Expect rough edges. Read [SECURITY.md](SECURITY.md) before exposing an instance to a network.

## Features

- **Import a project:** the Import project button (or ask the PM, like "pull in my-game") brings in a folder from this computer or a git repo. Its images, video, audio and models land in the media pane, and the PM can read every file, put its docs in the document and load its HTML pages into Web mode. Hidden files and secrets like `.env` and keys are never read.
- **Doc mode:** where Studio opens. A blank page like a Word doc: headings, bold, italic, lists, links, quotes, images from the media pane. It saves as you type, and Export gives you .html (opens in Word) or .md. Select text to point the PM at it ("rewrite this").
- **Web mode:** live site builder. Click an element to point at it, edit text in place, drop images on the page.
- **3D mode:** a three.js viewport in the browser. Gray-box with shapes, move/rotate/scale with the gizmo (pick the tool in the rail on the left of the viewport, or press Q W E R), drop in .glb models.
- **Image mode:** a layered picture editor, like a small Photoshop. Layers (add, duplicate, reorder, merge, flatten, hide, lock, opacity, 16 blend modes), brush, hard-edged pencil and eraser (size, hardness, opacity), paint bucket, rectangle, ellipse and lasso selections plus the magic wand (Shift adds, Alt takes away), crop, resize, canvas size, rotate and flip for the image or one layer, text, eyedropper, adjustments with live preview (brightness/contrast, hue/saturation, levels, curves, color balance, vibrance, threshold, posterize, invert, grayscale, sepia) and filters (blur, sharpen, noise, pixelate, edges, emboss). Every edit is an undoable step. Open a picture with **Edit** on its media pane tile; File › Export saves PNG, JPEG or WebP back to the media pane. The tools sit in an icon rail on the left of the canvas, with the foreground and background colors at the bottom; the selected tool's settings show in the bar above the canvas. Your edits draw in the browser at once and save to the server in the background (the zoom box says "saving…" until they're in), so drawing never waits on the network. Keys: V move, B brush, N pencil, E eraser, G fill, M select (Shift+M ellipse), L lasso, W wand, C crop, T text, I picker, H or Space to pan, [ ] brush size, X swap colors, D black and white, Ctrl+D deselect, wheel to zoom, 0 fit, 1 actual size.
- **The PM edits pictures too:** every tool is a PM command, and it can look at the image (or one layer, or a zoomed region with a grid) to check its work. Draw a rough sketch, say "draw this better", and it looks at your sketch, redraws it neatly on a new layer with clean vector shapes, compares, fixes, and hides your sketch.
- **AI redraw (optional):** with ComfyUI on the machine Studio runs on, the PM can also turn a sketch into a painted, finished picture on your own GPU. See [AI redraw](#ai-redraw-optional).
- **Media in the chat:** the PM can put pictures, audio and video in its replies (from the media pane, a file on this computer, a viewport picture or a web address). Click one to pop it out: zoom with the wheel, drag to pan, Fit, 1:1, rotate, next and previous; audio and video get play, seek, volume, speed, loop, frame steps and full screen. Download it or add it to the media pane from there. The media pane's player has the same pop-out (⤢).
- **PM memory:** the PM keeps a short cheat sheet (one line per topic, decision, rule or to-do) that goes into its prompt on every turn, so caching and compaction can't make it forget. Details live in notes, and every chat is kept, including cleared ones. The PM searches and reads them (memory_search, memory_read) before answering about earlier work, and saves new things as you go (cheat_sheet_update, memory_write). After each turn a quick pass on a small model (same subscription) updates the sheet too. When the sheet is full, the oldest ordinary lines move into the "older-topics" note, still searchable; your rules and ★ pinned lines always stay, and only you can remove them. Open **🧠** in the PM panel to see, edit, pin, add or delete lines and notes, or search everything.
- **Project leads:** every project you bring in gets its own lead, a second Claude locked to that project. It has its own chat, its own memory (cheat sheet, notes, old chats) and its own model, and it can't see other projects or their memory. Its project commands always work on its own project, and with full access its file tools only reach the project folder and the media folder (Bash commands that name paths outside them are turned down; this is a guard, not a sandbox). The main PM keeps your rules and one line per project, hands project work to a lead with **ask_lead**, and checks them with **list_leads** and **get_lead_status**. Leads write back with **report_to_pm**; those reports show up in the main PM's chat, reach it at its next step if it's working, and start a short turn of its own if it's idle (20 s after the last report, so a burst makes one turn). It can also read a lead's chat without interrupting it (**read_lead_chat**), see how long a lead's turn has really been running (busy_for_seconds in **get_lead_status**), stop a hung one (**cancel_lead**), start a brand-new project with its first task (**project_create**) and switch every lead's model at once (**set_lead_model** with project "all"). Every message between them is in both chats and in the lead's channel log. Pick **Main PM** or a lead from the menu at the top of the PM panel to talk to it directly; ● means working, ⏳ waiting for your Allow, • new messages. The model menu and 🧠 follow whichever chat is open.
- **Private keys:** **🔑** in the top bar holds API keys and tokens (Rodin, Meshy and the like). Give each a name like `MESHY_API_KEY` and paste the value. After that Studio shows only its last 4 characters and never sends the value back to the browser; you can add a note, replace or delete it. Keys are kept in one owner-only file (0600) outside the code and outside the PM's memory: `/etc/anvil-studio.keys.json` when Studio runs as root, otherwise `~/.config/anvil-studio/keys.json` (or `STUDIO_KEYS_FILE`). The PM and the leads see the names only (keys_list); their commands get each key as an environment variable by that name, and any key value that shows up in the chat, the command log, memory or saved chats is replaced by its name. A name set in the env file wins over a key with the same name. A key the PM prints with a command of its own still reaches the model, so the PM is told never to.
- **Talk while it works:** Send stays open while the PM (or a lead) is busy; the button says Queue. Your message shows greyed in the chat, the PM sees it at its next step and can change course, and it still gets its own turn after the current one. ✕ on a queued message (or Clear queue) takes it back out. Stop ends the current turn but keeps the queue. When the main PM asks a busy lead something, it queues the same way.
- **Usage and caching:** each PM reply shows how much of its input came from the prompt cache ("cache 92%"; hover for the token counts), and the PM can answer "how's our usage?" with **usage_stats**. Every turn is logged in `usage.jsonl` in the data folder. To keep the cache working, the memory block in the PM's prompt stays as it was when the chat started; lines the memory pass changes after that reach the PM in its next message instead, and the block is rebuilt when the chat is cleared or compacted (`PM_MEMORY_FREEZE=off` goes back to rebuilding it every turn).
- **Timers and check-ins:** ask the PM to check back later ("look at the build in an hour", "remind me tomorrow morning") and it sets a timer (**set_timer**, **list_timers**, **cancel_timer**) that fires as a turn for the PM or one lead, not as a message to you. Timers are kept across restarts (one that came due while Studio was off fires when it starts) and show above the chat input with ✕ to cancel. Every 30 minutes (`PM_CHECKIN_MIN`, 0 = off) the idle main PM gets a check-in to look over the leads, only when a lead did something since the last one; an all-fine answer folds into one small line.
- **Plans and the task board:** for real work the PM (and each lead) keeps a plan with **plan_update**: steps marked ○ to do, ◐ doing, ✓ done or ⛔ stuck, plus what it's waiting on you for. The open chat's plan sits above the messages (click ▾ to fold it, click a step's mark to tick it; the PM hears about your change). **📋** in the PM panel opens the task board: one card per chat with its open steps, queued messages and whether it's working, and anything waiting on you highlighted at the top (an Allow click, a question it asked, or what its plan says it needs), followed by the timers and the ideas pinned in memory (say "pin that"). Click a card to open that chat.
- **Long chats:** nothing is lost when a chat gets long. Just before it's compressed, what happened is written as short bullets to the **session-log** note (🧠 panel), which only ever grows, and the PM is told to read it when it loses track. With `PM_BACKEND=cli`, Claude Code compresses the chat itself. With `PM_BACKEND=api`, Studio does: past `PM_COMPACT_CHARS` of history, everything but the newest turns becomes bullets at the top of the chat, old tool results are cut to 300 characters, and once the bullets pass `PM_SUMMARY_ARCHIVE_CHARS` they move to the session log and a short recap stays.
- **Git Keeper** (full access only): a fixed agent, next to the leads in the chat picker, that keeps every project's git history in order. Every 30 minutes (`KEEPER_CHECKIN_MIN`, 0 = off), when anything happened in Studio since its last check, it runs `git status` in each project, runs that project's own tests, and commits what passes with a real message (it reads the lead's chat for what changed). Failing tests are reported, not committed. It never pushes, rebases, amends, resets or throws changes away: Studio blocks those commands for it outright, even with a click. It has its own memory, so tell it once how a project is tested. `STUDIO_KEEPER=off` leaves it out.
- **Agent teams** (full access only): ask the PM to give a project's lead a team ("give my-game an implementer and a reviewer") and the lead becomes an Orchestrator with specialist roles it hands work to: spec writer, planner, architect, codebase navigator, implementer, test author, debugger, reviewer, security auditor, docs and DevOps/CI. Each role is a Claude Code subagent with its own prompt; the look-only roles (reviewer, auditor, planner and so on) can't edit files. The lead carries findings between roles until they're resolved, for example a reviewer's blocking finding goes to the implementer and back for a re-check. Each role can run its own model (`set_lead_team` / the lead's `team_set`, with models such as `{"reviewer": "claude-opus-5-5"}`); by default they use the lead's. The lead's banner shows its team.
- **Shipping rules:** before the PM or a lead publishes anything, it reads **shipping_rules**: where this install hosts web apps and the steps that keep a shared live server safe (its own systemd service on a free port, only add an nginx `location`, `nginx -t` then reload, never restart, relative URLs under a subpath, check the real public URL), plus what app stores need from you. Set `STUDIO_HOSTING` to `this_server` (with `STUDIO_DOMAIN`) when this computer's nginx serves your site, or `other` with `STUDIO_HOSTING_NOTES` saying where the site really lives; add `mobile` for app-store work. With nothing set, the PM asks you where things should go live.
- **Folding panes:** ☰ in the top bar (or « in the left pane) hides the left pane; ▾ folds the media pane. Both are remembered, and the PM can open or close them too.
- **PM vision:** the PM can see the 3D viewport. It asks your open Studio tab to render the scene (your own camera, or front, side, top and close-ups of one object) and looks at the pictures, and it checks its work that way after edits. The pictures it looked at show as thumbnails in the chat. It needs a Studio tab open; with none it works from the scene data.
- **Play:** press ▶ Play in 3D mode and walk the scene in first person (WASD, mouse, Space, Shift). Press **T** on anything you're looking at: the game freezes, that object is attached to your message, and the PM edits it in front of you. Click the viewport to keep playing from the same spot. Esc pauses, Q leaves play. Every edit is an undoable step.
- **Blender backend (optional):** a small agent runs Blender headless on any machine you choose for converting FBX/OBJ/STL and so on to .glb, and for Blender Python scripts. CAD comes later on the same agent.
- App and CAD modes are placeholders for now.

## How it fits together

```
browser ──https──> your reverse proxy (nginx / Caddy) ──> Studio on 127.0.0.1:4646
                                                            │  (optional, private network only)
                                                            └──> backend agent :4747 -> Blender
```

Studio is a Node.js web app. It can run on one machine with everything else, or on a server with the Blender agent on a second machine reached over a private network (a VPN, WireGuard, Tailscale or a LAN). The agent should never be on a public interface.

## Quick start (one machine)

Needs Node 20+.

```bash
git clone https://github.com/hanos1987/anvil-studio.git
cd anvil-studio
npm install
cp .env.example .env      # set STUDIO_PASSWORD (12+ characters) and the PM sign-in below
npm run start:env         # http://127.0.0.1:4646/
```

For a quick try on your own machine only, `STUDIO_AUTH=off npm start` skips the login. Never do that on anything others can reach.

## Sign the PM in

The PM runs through the Claude Agent SDK, which drives Claude Code with your Claude Pro or Max sign-in, so you don't need an API key. `npm install` brings the Claude Code runtime with it.

```bash
node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude setup-token
# (use the folder for your platform, or `claude setup-token` if Claude Code is installed)
# Open the link it prints, sign in, paste the code back. It prints a long-lived token.
# Put it in your env file:
#   PM_BACKEND=cli
#   CLAUDE_CODE_OAUTH_TOKEN=<the token>
```

Prefer an API key? Set `PM_BACKEND=api` and `ANTHROPIC_API_KEY=...` instead. Pick the PM's model and effort in the chat header; usage counts toward your own Claude plan or API account. Keep these tokens in an env file with mode 600, never in the repo.

## Server install (Linux, systemd)

```bash
# as root
useradd --system --create-home --shell /usr/sbin/nologin anvil
mkdir -p /opt/anvil-studio /var/lib/anvil-studio && chown anvil:anvil /var/lib/anvil-studio
git clone https://github.com/hanos1987/anvil-studio.git /opt/anvil-studio
cd /opt/anvil-studio && npm install --omit=dev
cp deploy/studio.env.example /etc/anvil-studio.env && chmod 600 /etc/anvil-studio.env
nano /etc/anvil-studio.env            # STUDIO_PASSWORD, PM sign-in, BASE_PATH
cp deploy/anvil-studio.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now anvil-studio
curl -s localhost:4646/studio/healthz  # should print {"ok":true}
```

Then put Studio behind HTTPS: add `deploy/nginx-studio.conf` inside your site's `server { }` block and run `nginx -t && systemctl reload nginx`, or use `deploy/Caddyfile.snippet` with Caddy. Open `https://your-domain/studio/` and sign in.

To update: `cd /opt/anvil-studio && git pull && npm install --omit=dev && systemctl restart anvil-studio`.

### Full access to the computer (optional)

Off by default, and **read [SECURITY.md](SECURITY.md) first: full access is remote control of the computer** for anyone who can sign in. Use a long, unique password and HTTPS.

With it off, the PM then has Studio's commands and web search only. With it on, the PM also gets Claude Code's own tools (Bash, Read, Write, Edit, Glob, Grep, NotebookEdit, WebFetch, WebSearch, TodoWrite) on the computer Studio runs on.

- Ordinary work just runs: reading, searching, editing and writing files, building and running projects, git commits, checking services, Studio commands and Blender scripts.
- Risky steps show in the chat with **Allow** and **Deny** and wait for your click: recursive or broad deletes, disks and partitions, starting or stopping services, installing system software, users and permissions, firewall and SSH, shutdown and reboot, files that may hold passwords or keys, changes to system folders, `git push`, and git commands that throw work away. The card says why it's asking. The rules are in `server/risk.js`; they catch honest mistakes, they aren't a sandbox.
- `PM_APPROVAL` changes this: `risky` (default) as above, `all` asks before every Bash, Write and Edit, `none` never asks.
- "Allow all this session" in the PM panel skips the asking until you clear the chat or Studio restarts.
- Every call, allowed or not, is written to `pm-commands.log` in `ANVIL_DATA`.
- A red "full access" badge shows in the top bar while it's on.

Turn it on (safe to paste twice):

```bash
sed -i '/^PM_FULL_ACCESS=/d;/^PM_WORKDIR=/d' /etc/anvil-studio.env
printf 'PM_FULL_ACCESS=1\nPM_WORKDIR=/srv/projects\n' >> /etc/anvil-studio.env   # any folder the service user can use
```

The service runs as the `anvil` user, so the PM can only reach what `anvil` can. To give it the whole computer, run the service as root. This is a choice, not the default:

```bash
mkdir -p /etc/systemd/system/anvil-studio.service.d
printf '[Service]\nUser=root\nGroup=root\nProtectSystem=no\nNoNewPrivileges=no\n' > /etc/systemd/system/anvil-studio.service.d/full-access.conf
systemctl daemon-reload && systemctl restart anvil-studio
```

To undo it: `rm /etc/systemd/system/anvil-studio.service.d/full-access.conf && chown -R anvil:anvil /var/lib/anvil-studio && systemctl daemon-reload && systemctl restart anvil-studio`, and set `PM_FULL_ACCESS=0`.

The PM is told never to restart Studio itself, since that would cut off the chat.

## Blender backend agent (optional)

Needs Node 20+ and Blender 4.x or later on the machine that will run it. It has no dependencies.

1. Make a token: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
2. Copy the `backend` folder to that machine.
3. **Linux:** copy `deploy/backend.env.example` to `/etc/anvil-backend.env` (mode 600), fill it in, set `User=` in `deploy/anvil-backend.service` to an unprivileged account, and install the unit.
   **Windows:** edit `deploy/start-backend.ps1` (paste the token, set `HOST`), then run `powershell -ExecutionPolicy Bypass -File deploy\start-backend.ps1`. Task Scheduler can start it at login.
4. Set `HOST` to `127.0.0.1` if Studio runs on the same machine, or to that machine's private-network address otherwise.
5. In Studio's env file set `BACKEND_URL=http://<agent address>:4747` and `BACKEND_TOKEN=<same token>`, then restart Studio. The **Blender** pill at the top turns green when it can reach the agent.

Check it: `curl -H "Authorization: Bearer <token>" http://<agent address>:4747/health`.

`ALLOW_SCRIPTS=1` lets the PM run arbitrary Blender Python on that machine. It's off by default; see [SECURITY.md](SECURITY.md) before turning it on.

## AI redraw (optional)

Off by default. It turns a rough sketch into a finished picture that follows its shapes, using ControlNet scribble in a local [ComfyUI](https://github.com/comfyanonymous/ComfyUI) on the machine where Studio runs. No API keys; nothing leaves that machine. It needs an NVIDIA GPU with about 6 GB or more.

1. Install ComfyUI (its README has the steps) and start it: `python main.py --listen 127.0.0.1 --port 8188`.
2. Put a Stable Diffusion 1.5 checkpoint in `ComfyUI/models/checkpoints/` (the default name is `v1-5-pruned-emaonly.safetensors`) and the ControlNet scribble model `control_v11p_sd15_scribble.pth` in `ComfyUI/models/controlnet/`.
3. In your env file set `IMAGE_AI=comfyui`, then `systemctl restart anvil-studio`. The startup log line says "AI redraw: ComfyUI at …".

Other models work too: build the graph in ComfyUI, use Workflow › Export (API), put `{{IMAGE}}`, `{{PROMPT}}`, `{{NEGATIVE}}`, `{{SEED}}`, `{{STEPS}}`, `{{STRENGTH}}`, `{{WIDTH}}`, `{{HEIGHT}}` where they belong, and point `COMFYUI_WORKFLOW` at the file. `deploy/comfyui-scribble-sd15.json` is the default to copy from.

## Settings (web app)

| Setting | What it does |
| --- | --- |
| `STUDIO_PASSWORD` | Login password. Required unless `STUDIO_AUTH=off`. |
| `BASE_PATH` | URL prefix, like `/studio`. Empty to serve at `/`. |
| `HOST`, `PORT` | Where it listens. Default `127.0.0.1:4646`. |
| `ANVIL_DATA` | Workspace, chat, uploads and the session secret. Default `./data`. |
| `PM_BACKEND` | `cli` (default): Claude subscription through the Claude Agent SDK. `api`: Claude API key. |
| `CLAUDE_CODE_OAUTH_TOKEN` | cli mode: the token from `claude setup-token`. |
| `CLAUDE_CONFIG_DIR` | cli mode: where Claude Code keeps the PM's sessions. Use a folder under `ANVIL_DATA`. |
| `ANTHROPIC_API_KEY` | api mode: Claude API key. Ignored in cli mode. |
| `PM_FULL_ACCESS` | cli mode: `1` gives the PM Bash, files and web fetch on this computer, with Allow / Deny on each Bash, Write and Edit. Default off. |
| `PM_APPROVAL` | With full access: `risky` (default) asks only before risky steps, `all` before every Bash, Write and Edit, `none` never. |
| `PM_WORKDIR` | Full access: the folder the PM starts in. Default: the service user's home folder. |
| `BACKEND_URL`, `BACKEND_TOKEN` | The optional Blender backend agent. |
| `IMAGE_AI` | `comfyui` turns on AI redraw in Image mode. Default off. |
| `PM_MEMORY_BUDGET` | Size of the PM's cheat sheet in characters. Default 1500. |
| `PM_MEMORY_UPKEEP` | `off` stops the memory pass after each PM turn. Default on. |
| `PM_MEMORY_MODEL` | Model for that pass. Default `claude-haiku-5-5`. |
| `STUDIO_KEYS_FILE` | Where the 🔑 private keys are kept. Default `/etc/anvil-studio.keys.json` as root, else `~/.config/anvil-studio/keys.json`. |
| `LEAD_ASK_WAIT_MS` | How long the main PM waits for a lead's answer before going on (the answer then comes as a report). Default 600000 (10 minutes). |
| `PM_MAX_STEPS` | Most steps in one PM turn before it pauses. Default 400; `0` means no cap (Stop still works). |
| `STUDIO_TZ` | Time zone for the PM's clock, like `Europe/Berlin`. Default: this computer's zone. |
| `PM_WAKE_ON_REPORT` | `off` makes lead reports wait for your next message instead of waking the idle main PM. Default on. |
| `PM_MEMORY_FREEZE` | `off` rebuilds the memory block in the prompt every turn instead of keeping it steady for the cache. Default on. |
| `PM_CHECKIN_MIN` | Minutes between the main PM's check-ins on the leads (skipped when no lead did anything). Default 30; `0` turns them off. |
| `PM_COMPACT_CHARS` | api mode: compress the chat once its history passes this many characters. Default 120000. |
| `PM_COMPACT_KEEP_CHARS` | api mode: how much recent history (whole turns) stays word for word. Default 40000. |
| `PM_SUMMARY_ARCHIVE_CHARS` | api mode: once the running summary passes this, it moves to the session-log note and a short recap stays. Default 12000. |
| `STUDIO_KEEPER` | `off` leaves Git Keeper out. It only runs with full access. |
| `KEEPER_CHECKIN_MIN` | Minutes between Git Keeper's checks (skipped when nothing happened in Studio). Default 30; `0` turns them off (you can still ask it to check). |
| `STUDIO_HOSTING` | Where web apps go live: `this_server` or `other`; add `,mobile` for app stores. Unset: the PM asks. |
| `STUDIO_DOMAIN` | The domain your site is served at (for `this_server`, and the URL to check). |
| `STUDIO_HOSTING_NOTES` | For `other`: a sentence or two on where the site lives and how to reach it. Keep it in the env file. |
| `COMFYUI_URL` | Where ComfyUI listens. Default `http://127.0.0.1:8188`. |
| `COMFYUI_WORKFLOW` | An API-format workflow with placeholders. Default `deploy/comfyui-scribble-sd15.json`. |
| `COMFYUI_CHECKPOINT`, `COMFYUI_CONTROLNET` | Model file names for the default workflow. |
| `SESSION_SECRET` | Optional; otherwise one is made and kept in `ANVIL_DATA`. |

## How it's built

- `server/registry.js`: the action registry. Every command has a name, a description and an input schema. The UI calls them through `POST api/action`, and the PM gets the same list as its tools. `api/actions` lists them.
- `server/doc.js`: Doc mode, the blank page Studio opens on. One rich-text document kept as clean HTML, with an id on every block (d1, d2, ...) so the PM can edit "the second paragraph". Exports to Markdown and HTML (Word opens the HTML file).
- `server/workspace.js`: the single source of truth (doc, page, scene, assets, flow), with named undo history. Every browser stays in sync over server-sent events.
- `server/scene.js`: the 3D scene as data (meters, degrees, y up), with world bounds the PM can read.
- `server/pm.js`: the PM. In cli mode the action registry is an in-process MCP server handed to the Claude Agent SDK, with every built-in Claude Code tool turned off unless `PM_FULL_ACCESS=1`; in api mode it runs its own tool loop on the Messages API. Default model Sonnet 5.5, switchable in the chat header.
- `server/auth.js`: password login with a signed cookie, and a limit on wrong tries.
- `server/backend.js` and `backend/agent.js`: the link to the backend agent and the agent itself (`backend/blender/*.py` run inside Blender).
- `public/scene3d.js`: the three.js viewport and play mode. three.js is served from `node_modules` at `vendor/three/`.

## Licensing and Blender

Anvil Studio is released under the [MIT License](LICENSE).

Blender (and FreeCAD, planned for CAD mode) are GPL-licensed. Anvil Studio never links to them or bundles them: the agent starts Blender as a **separate process** (`blender --background --python ...`) and talks to it through files and command-line arguments. That keeps Studio's own code under MIT. The small scripts in `backend/blender/` run inside Blender and use its Python API; they're MIT too, which is GPL-compatible. You install Blender yourself under its own license.

Dependencies keep their own licenses: three.js (MIT), linkedom (ISC), zod (MIT), the Anthropic SDK (Apache-2.0), and the Claude Agent SDK (Anthropic's own terms, see its package README). The PM uses your own Claude subscription or API key, under Anthropic's terms.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Please report security problems privately, as described in [SECURITY.md](SECURITY.md).
