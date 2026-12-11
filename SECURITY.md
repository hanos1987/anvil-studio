# Security

Anvil Studio gives an AI agent (the PM) control of a workspace, and optionally lets it run code through Blender. Treat a running instance like a remote shell into your creative files: keep it private unless you know what you're exposing.

## Reporting a vulnerability

Please don't open a public issue for a security problem. Use GitHub's **private vulnerability reporting** on this repository (Security tab → Report a vulnerability). Include steps to reproduce and the version or commit. We'll reply as soon as we can and credit you in the fix unless you'd rather stay anonymous.

## The login

- Studio has a single shared password (`STUDIO_PASSWORD`). Anyone with it can use the PM, read and change the workspace, and upload or download every asset.
- Sessions are an HMAC-signed cookie, valid for 30 days. The signing key is `SESSION_SECRET`, or a random one generated into `ANVIL_DATA/session-secret` (mode 600). Delete that file, or change `SESSION_SECRET`, to sign everyone out.
- Wrong passwords are rate-limited per client IP (a short cap per 10 minutes). The limit keys on `CF-Connecting-IP` or `X-Forwarded-For` when present, so only expose Studio through a proxy that sets those headers itself; reached directly, a client can spoof them to dodge the limit.
- Studio refuses to start with an empty password, the example password, or one shorter than 12 characters. Use a long, unique one.
- `STUDIO_AUTH=off` removes the login entirely. Only use it when Studio listens on `127.0.0.1` and nobody else can reach that machine, or when a proxy in front of it enforces its own authentication.
- Serve Studio over **HTTPS** when it's reachable from any network. The password and cookie are sent with every request.
- There's no multi-user model yet: no accounts, roles or per-user audit log.

## The PM

- By default the PM's only tools are Studio's own commands (the action registry) and web search. In cli mode every built-in Claude Code tool (shell, file access) stays off unless you turn on full access (below).
- The PM still acts with your authority inside the workspace: it can rewrite pages, delete scene objects and, if the backend allows it, run Blender scripts. Every change is an undoable history step, but undo isn't a backup. Back up `ANVIL_DATA`.
- Content you load (web pages, models, text) is shown to the PM. Treat it like any input to an AI agent: it could try to steer the PM. Don't give the PM capabilities you wouldn't want an untrusted page to trigger.
- `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` are credentials. Keep them in an env file with mode 600, never in the repo.

## PM memory

- The PM's cheat sheet, notes and every chat transcript (including cleared chats) are stored as plain files in `ANVIL_DATA/memory`. Treat that folder as private: it holds whatever you told the PM.
- `data/` is git-ignored. Never commit `ANVIL_DATA` or copy it into a public repo. Delete files there (or use the Memory panel) to make the PM forget.
- The after-turn memory pass sends the latest exchange to a small model on your own Claude account. `PM_MEMORY_UPKEEP=off` turns it off.

## Private keys (🔑 panel)

- Keys pasted into the panel are stored in one owner-only file (mode 600) outside the code and outside `ANVIL_DATA`: `/etc/anvil-studio.keys.json` as root, otherwise `~/.config/anvil-studio/keys.json`, or `STUDIO_KEYS_FILE`. Never point `STUDIO_KEYS_FILE` inside the repo.
- The browser never gets a value back (only the last 4 characters), and the PM sees names only. Values are masked in chat, logs and memory, but a command the PM runs can still print one, so treat full access with keys loaded as handing those keys to the PM.
- Anyone with the Studio password can use the keys through the PM. Revoke a key at its provider if you think it leaked.

## Project leads

- Each imported project gets its own lead (a second Claude) whose file tools are limited to that project and the media folder. Like the full-access risk rules, this is a guard, not a sandbox.

## The backend agent and `ALLOW_SCRIPTS`

- The agent requires a shared bearer token (`AGENT_TOKEN`, 16+ characters, compared in constant time). Studio sends it as `BACKEND_TOKEN`.
- The agent speaks plain HTTP. Bind it to `127.0.0.1` or a private address (for example a Tailscale IP), **never a public interface**, and don't port-forward it.
- With `ALLOW_SCRIPTS=0` (the default) the agent only converts model files with fixed scripts.
- With `ALLOW_SCRIPTS=1` the PM can send **arbitrary Blender Python**, which runs with the full rights of the agent's user account. Blender Python can read and write any file that user can, open network connections and start programs. In practice this is remote code execution on that machine for anyone who controls the PM: you, anyone with the Studio password, and any content that manages to steer the PM.
  - Run the agent as a dedicated, unprivileged user (the systemd unit has a `User=` line for this). Never as root or an admin.
  - Prefer a separate machine, VM or container with nothing sensitive on it.
  - Turn scripts on when you want the PM doing real Blender edits, and off again afterwards.

## Full access mode (`PM_FULL_ACCESS=1`)

Off by default. When it's on, the PM also gets Claude Code's own tools (shell, read/write/edit files, web fetch) on the computer Studio runs on. **That is remote control of that computer** for anyone who can sign in to Studio, and for any content that manages to steer the PM.

- Use a long, unique `STUDIO_PASSWORD` and HTTPS. Studio refuses short or example passwords, but that's a floor, not a recommendation.
- With `PM_APPROVAL=risky` (the default) ordinary work runs without asking, and risky steps wait for **Allow / Deny** in the chat: big or recursive deletes, disks, services, installs, users and permissions, firewall and SSH, reboot, files that may hold secrets, system folders, `git push` and git commands that throw work away. The rules are in `server/risk.js`. They catch honest mistakes; **they are not a sandbox**, and a determined command can slip past a pattern. `PM_APPROVAL=all` asks before every shell command and file write.
- Every call, allowed or not, is logged to `pm-commands.log` in `ANVIL_DATA`.
- The service runs as an unprivileged `anvil` user by default, so the PM can only reach what that user can. Running Studio as root (the `full-access.conf` drop-in in the README) gives it the whole machine. Only do that on a machine you're happy to lose, and never on an instance other people can reach.
- "Allow all this session" skips the asking until the chat is cleared or Studio restarts. Use it sparingly.

## Git Keeper

- With full access, Git Keeper runs each project's own tests on a schedule and commits what passes. Running a project's tests runs that project's code, so only import projects you trust. It never pushes; Studio blocks push, rebase, amend, reset and discard commands for it. `STUDIO_KEEPER=off` turns it off.

## Deployment checklist

- [ ] Long, unique `STUDIO_PASSWORD`; HTTPS in front.
- [ ] Studio bound to `127.0.0.1` behind the proxy.
- [ ] Env files mode 600 and outside the repo.
- [ ] Agent bound to localhost or a private network, with a random token.
- [ ] `ALLOW_SCRIPTS=0` unless you need it; agent under an unprivileged user.
- [ ] `PM_FULL_ACCESS=0` unless you need it, and Studio not running as root.
- [ ] Regular backups of `ANVIL_DATA`.
