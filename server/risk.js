// Decides which of the PM's own computer actions are risky enough to ask about.
// Ordinary work (reading, searching, editing files, building, running scripts,
// git commit) goes ahead. Steps that are destructive, hard to undo, change the
// system or touch secrets come back with a plain reason, and Studio asks.
//
// This is a safety net for honest mistakes, not a sandbox: a determined command
// can always be written so a pattern misses it.

import os from "node:os";
const HOME = os.homedir();

const SYSTEM_DIRS = ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/boot", "/sys", "/proc", "/dev", "/var/lib", "/var/spool", "/opt", "/srv", "/snap"];
const SECRET = [
  /(^|\/)\.env(\.[\w.-]+)?$/,
  /(^|\/)\.ssh(\/|$)/,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /\.(pem|key|p12|pfx|keystore|jks|gpg|asc)$/i,
  /(^|\/)(credentials|secrets?|\.netrc|\.pgpass|\.git-credentials|\.npmrc|\.pypirc)(\.\w+)?$/i,
  /(^|\/)\.(aws|gnupg|docker|kube)(\/|$)/,
  /(^|\/)\.claude(\.json|\/\.credentials\.json)$/,
  /^\/etc\/(shadow|gshadow|sudoers)/,
  /^\/etc\/anvil-[\w-]+\.env$/,
  /^\/etc\/anvil-[\w.-]+\.keys\.json$/, // Studio's private keys
  /(^|\/)anvil-studio\/keys\.json$/,
];

const norm = (p) => String(p || "").replace(/\/+$/, "") || "/";
const inSystem = (p) => SYSTEM_DIRS.some((d) => p === d || p.startsWith(d + "/"));
const isSecret = (p) => SECRET.some((r) => r.test(p));

// Exceptions inside system folders that are fine to write: the Studio checkout
// itself is under /opt, and editing its code is normal work.
const WRITABLE = [/^\/opt\/anvil-studio\/(?!\.git\/)/];

export function filePathRisk(tool, p) {
  if (!p) return null;
  const path = norm(p);
  if (isSecret(path)) return `${tool === "Read" ? "reads" : "changes"} a file that may hold passwords or keys (${path})`;
  if (tool === "Read") return null;
  if (inSystem(path) && !WRITABLE.some((r) => r.test(path))) return `changes a system file (${path})`;
  return null;
}

// Each rule: [pattern, reason]. Patterns run on each simple command of the line.
const BASH_RULES = [
  [/^rm\b.*\s-[a-zA-Z]*[rR]|^rm\b.*\s--recursive/, "deletes a folder and everything in it"],
  [/^rm\b.*\s(\/|~|\$HOME|\/\*|\.\.?|\*)(\s|$)/, "deletes broadly (/, home, . or *)"],
  [/^find\b.*\s(-delete|-exec\s+rm)\b/, "deletes every file it finds"],
  [/^(shred|wipefs|mkfs(\.\w+)?|mkswap|fdisk|sfdisk|gdisk|parted|sgdisk|cryptsetup|lvremove|vgremove|pvremove|zpool\s+destroy|zfs\s+destroy)\b/, "changes disks or partitions"],
  [/^dd\b.*\bof=/, "writes raw to a disk or file"],
  [/^(mount|umount|swapoff|swapon)\b/, "mounts or unmounts drives"],
  [/^systemctl\b(?!\s+(--\S+\s+)*(status|show|cat|list-[\w-]+|is-active|is-enabled|is-failed|--version)\b)/, "starts, stops or changes a system service"],
  [/^service\s+\S+\s+(start|stop|restart|reload|force-reload)\b/, "starts or stops a system service"],
  [/^(shutdown|reboot|poweroff|halt)\b|^init\s+[06]\b|^systemctl\s+(reboot|poweroff|halt|suspend|hibernate)\b/, "shuts down or restarts the computer"],
  [/^(apt|apt-get|aptitude|dpkg|snap|flatpak|dnf|yum|zypper|pacman|apk|brew)\b(?!.*\b(list|search|show|policy|info|status|-l|-s|--list|query|-Q)\b)/, "installs, removes or upgrades system software"],
  [/^(npm|pnpm|yarn)\b.*\s(-g|--global)\b/, "installs software for the whole computer"],
  [/^pip3?\b.*\s--break-system-packages\b|^pip3?\s+uninstall\b/, "changes Python packages for the whole computer"],
  [/^(useradd|userdel|usermod|adduser|deluser|groupadd|groupdel|groupmod|passwd|chpasswd|chage|visudo|gpasswd)\b/, "changes users, groups or passwords"],
  [/^(chown|chgrp)\b/, "changes who owns files"],
  [/^chmod\b.*\s-[a-zA-Z]*R|^chmod\b.*\s(777|a\+w|o\+w)\b/, "changes permissions widely"],
  [/^(ufw|iptables|ip6tables|nft|firewall-cmd)\b(?!\s+(status|-L|--list|-S|list))/, "changes the firewall"],
  [/^(ssh-keygen|ssh-copy-id)\b/, "changes SSH keys"],
  [/^tailscale\s+(up|down|logout|set|serve|funnel)\b/, "changes the Tailscale network"],
  [/^crontab\b.*\s-[re]\b|^crontab\s+\S/, "changes scheduled jobs"],
  [/^(killall|pkill)\b|^kill\b.*\s-9?\s*1(\s|$)/, "stops running programs by name"],
  [/^git\b.*\spush\b/, "pushes to a remote repository"],
  [/^git\b.*\s(reset\s+--hard|clean\s+-[a-zA-Z]*f|checkout\s+--\s|restore\b(?!.*--staged)|branch\s+-D|stash\s+(drop|clear)|filter-branch|filter-repo|reflog\s+expire)/, "throws away git changes that can't be got back"],
  [/^(curl|wget)\b.*\|\s*(sudo\s+)?(ba|z|da)?sh\b/, "downloads and runs a script"],
  [/^(docker|podman)\s+(system\s+prune|volume\s+(rm|prune)|rm\b|rmi\b)/, "deletes containers or their data"],
  [/^(truncate)\b/, "empties a file"],
  [/^(sysctl\s+-w|modprobe|rmmod|insmod|update-grub|grub-install|efibootmgr)\b/, "changes the kernel or boot setup"],
];

// Splits a line into simple commands, drops sudo/env prefixes, keeps redirects.
function pieces(line) {
  return String(line)
    .split(/&&|\|\||;|\n|\|(?!\|)|\$\(|`/)
    .map((s) => s.trim().replace(/^\(+/, "").trim())
    .map((s) => s.replace(/^(sudo(\s+-\S+)*|env(\s+\w+=\S*)*|nohup|time|exec|command|xargs(\s+-\S+)*)\s+/g, "").replace(/^(\w+=\S*\s+)+/, ""))
    .filter(Boolean);
}

export function bashRisk(command) {
  const line = String(command || "");
  if (/\b(curl|wget)\b[^\n]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/.test(line)) return "downloads and runs a script";
  for (const cmd of pieces(line)) {
    for (const [re, why] of BASH_RULES) if (re.test(cmd)) return why;
  }
  // Writing over system or secret files with > or tee.
  for (const m of line.matchAll(/(?:>>?|\btee\s+(?:-a\s+)?)\s*(["']?)([~\/][^\s"';|&]+)\1/g)) {
    const p = norm(m[2].replace(/^~/, HOME));
    if (p === "/dev/null" || p.startsWith("/dev/std") || p.startsWith("/tmp/")) continue;
    if (isSecret(p)) return `writes to a file that may hold passwords or keys (${p})`;
    if (inSystem(p) && !WRITABLE.some((r) => r.test(p))) return `writes to a system file (${p})`;
  }
  // Moving or deleting things in system folders, or touching secrets at all.
  for (const cmd of pieces(line)) {
    const words = cmd.split(/\s+/);
    const verb = words[0];
    const paths = words.slice(1).filter((w) => /^[~\/]/.test(w)).map((w) => norm(w.replace(/^["']|["']$/g, "").replace(/^~/, HOME)));
    if (["rm", "mv", "cp", "ln", "rsync", "install", "sed", "perl"].includes(verb)) {
      const writesInPlace = verb !== "sed" && verb !== "perl" ? true : /\s-[a-zA-Z]*i/.test(cmd);
      if (writesInPlace) {
        const target = ["rm", "mv", "sed", "perl"].includes(verb) ? paths : paths.slice(-1);
        const bad = target.find((p) => inSystem(p) && !WRITABLE.some((r) => r.test(p)));
        if (bad) return `${verb === "rm" ? "deletes" : "changes"} something in a system folder (${bad})`;
      }
    }
    const secret = words.slice(1).filter((w) => !w.startsWith("-")).map((w) => norm(w.replace(/^["']|["']$/g, "").replace(/^~/, HOME))).find(isSecret);
    if (secret) return `touches a file that may hold passwords or keys (${secret})`;
  }
  return null;
}

// What the PM is about to do and why it needs asking, or null to just go.
export function riskReason(tool, input = {}) {
  if (tool === "Bash") return bashRisk(input.command);
  if (tool === "Write" || tool === "Edit" || tool === "Read") return filePathRisk(tool, input.file_path);
  if (tool === "NotebookEdit") return filePathRisk(tool, input.notebook_path);
  return null;
}

// PM_APPROVAL: risky (default) asks only for risky steps, all asks for every
// Bash/Write/Edit, none never asks.
export const APPROVAL_MODES = ["risky", "all", "none"];
export function approvalMode(v = process.env.PM_APPROVAL) {
  const m = String(v || "risky").toLowerCase().trim();
  return APPROVAL_MODES.includes(m) ? m : "risky";
}
