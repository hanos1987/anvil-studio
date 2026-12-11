// A lead's agent team: specialist roles the lead (as Orchestrator) hands
// work to with Claude Code's Agent tool. Each role is a subagent with its own
// prompt and, if set, its own model. Roles report back to the lead, which
// passes work between them (a reviewer's findings go back to the implementer
// and get re-checked), so accountability runs through the lead.
//
// Only in cli mode with full access: subagents need Claude Code.

// write: false roles look but don't change files (Read, Glob, Grep, Bash for
// running tests and git log, web lookups).
export const ROLES = [
  { id: "spec-writer", label: "Spec writer", job: "Turns vague asks into acceptance criteria", write: false, rec: "claude-sonnet-5-5" },
  { id: "planner", label: "Planner", job: "Ordered task list with dependencies", write: false, rec: "claude-sonnet-5-5" },
  { id: "architect", label: "Architect", job: "System design and tech choices", write: false, rec: "claude-fable-5-2" },
  { id: "codebase-navigator", label: "Codebase navigator", job: "Finds files and symbols, gathers the context a task needs", write: false, rec: "claude-haiku-5-5" },
  { id: "implementer", label: "Implementer", job: "Writes the code", write: true, rec: "claude-sonnet-5-5" },
  {
    id: "test-author",
    label: "Test author",
    job: "Writes tests, ideally before the implementation",
    write: true,
    rec: "claude-sonnet-5-5",
    add: "When a test shows something the implementation missed, or the implementation changes in a way that breaks a test's assumptions, say so plainly in your report with the failing case, so it goes back to the Implementer. Don't just file a result and move on if it points at a real problem.",
  },
  {
    id: "debugger",
    label: "Debugger",
    job: "Finds the root cause, not a patch over the symptom",
    write: true,
    rec: "claude-fable-5-2",
    add: "Work from evidence: reproduce it, form a hypothesis, test it. Report the root cause, how you confirmed it, and the smallest real fix. If you're handed the Implementer's attempt, check whether it fixes the cause or only the symptom.",
  },
  {
    id: "reviewer",
    label: "Reviewer",
    job: "Adversarial critique of a change",
    write: false,
    rec: "claude-opus-5-5",
    add: "When you find a real problem, give concrete, specific objections (file, line, what breaks, what to do), not vague concerns. Mark each finding blocking or minor. A blocking finding stays open until you've re-checked the revised work: if you're asked to re-review, check each earlier finding by name and say whether it's resolved.",
  },
  {
    id: "security-auditor",
    label: "Security auditor",
    job: "Vulnerable dependencies, injection, secrets in code",
    write: false,
    rec: "claude-opus-5-5",
    add: "Same as the Reviewer: concrete findings, each marked blocking or minor, and a finding stays open until you've verified the fix on a re-check. Never report a secret's value; name the file and line.",
  },
  { id: "docs", label: "Docs", job: "READMEs, decision records, changelogs", write: true, rec: "claude-haiku-5-5" },
  { id: "devops-ci", label: "DevOps/CI", job: "Pipelines, containers, deploys", write: true, rec: "claude-sonnet-5-5" },
];
const BY_ID = new Map(ROLES.map((r) => [r.id, r]));
const READ_TOOLS = ["Read", "Glob", "Grep", "Bash", "WebFetch", "WebSearch", "TodoWrite"];
const ALL_TOOLS = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebFetch", "WebSearch", "NotebookEdit", "TodoWrite"];

export function roleIds(list) {
  const ids = (Array.isArray(list) ? list : String(list || "").split(/[,\s]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  if (ids.length === 1 && ids[0] === "all") return ROLES.map((r) => r.id);
  const bad = ids.filter((x) => !BY_ID.has(x));
  if (bad.length) throw new Error(`Unknown role ${bad.join(", ")}. Roles: ${ROLES.map((r) => r.id).join(", ")}.`);
  return [...new Set(ids)];
}

// Applies a change to a team setting: { on, roles, models }.
export function changeTeam(team, { on, roles, add, remove, models }, models_ok) {
  const t = { on: !!team?.on, roles: [...(team?.roles || [])], models: { ...(team?.models || {}) } };
  if (roles !== undefined) t.roles = roleIds(roles);
  if (add !== undefined) t.roles = [...new Set([...t.roles, ...roleIds(add)])];
  if (remove !== undefined) {
    const out = new Set(roleIds(remove));
    t.roles = t.roles.filter((r) => !out.has(r));
  }
  for (const [id, m] of Object.entries(models || {})) {
    if (!BY_ID.has(id)) throw new Error(`Unknown role ${id}.`);
    if (!m) delete t.models[id];
    else if (!models_ok(m)) throw new Error(`Model for ${id} must be one of the model ids, or empty for the lead's own.`);
    else t.models[id] = m;
  }
  if (on !== undefined) t.on = !!on;
  if (t.on && !t.roles.length) t.roles = ["implementer", "reviewer"];
  t.roles = ROLES.map((r) => r.id).filter((id) => t.roles.includes(id)); // keep a steady order
  return t;
}

const rolePrompt = (r, project, team) => `You are the ${r.label} on the agent team for the project "${project.name}" (folder ${project.root}): ${r.job}. The project lead is the Orchestrator: it gave you this task and gets your final message as your report. Teammates right now: ${team.roles.filter((x) => x !== r.id).map((x) => BY_ID.get(x).label).join(", ") || "none"}.
- Stay within your role. If the task needs work outside it, say so in your report and name the role that should do it, rather than doing it yourself.${r.write ? "" : "\n- You look and report; you don't change files. Running tests, builds and read-only git commands is fine."}
- Your report is how the team stays on the same page. Make it specific: what you did or found, with file names, what's still open, and anything another role needs to act on (name the role). Your piece isn't done just because you reported it; it's done once whoever depends on it has what they need.${r.add ? `\n- ${r.add}` : ""}
- Keep it short and concrete. No secrets in your report (say where one is, never its value).`;

// The subagents for Claude Code's agents option.
export function teamAgents(team, project) {
  const out = {};
  for (const id of team?.roles || []) {
    const r = BY_ID.get(id);
    if (!r) continue;
    out[id] = { description: `${r.label}: ${r.job}.`, prompt: rolePrompt(r, project, team), tools: r.write ? ALL_TOOLS : READ_TOOLS, ...(team.models?.[id] ? { model: team.models[id] } : {}) };
  }
  return out;
}

// The lead's prompt as Orchestrator.
export function orchestratorNote(team) {
  const list = (team.roles || []).map((id) => `'${id}' (${BY_ID.get(id).label}: ${BY_ID.get(id).job})`).join(", ");
  return `

Your agent team: you're also the Orchestrator of a team of specialist roles on this project: ${list}. Hand a role real work with the Agent tool, subagent_type set to its exact id, and a prompt with everything it needs (it doesn't see this chat). Each role's final message comes back to you as its report.
- Your job: break down what's asked, give each piece to the role it fits, run independent pieces in parallel (several Agent calls in one step), and turn the team's work into one clear answer. Don't paste a role's raw report back to the person.
- Not every request needs the team. Answer simple things yourself, and route to only the roles the task really calls for.
- You're how the roles talk to each other, so carry the conversation through: when the Reviewer or Security auditor raises a blocking finding, send it to the Implementer to fix, then back to the same reviewer to re-check, until it's resolved. Do the same between Test author, Debugger and Implementer. A finding isn't closed because it was reported once.
- If a role you need isn't on the team, add it with team_set (it joins from your next turn), or do it yourself if it's small.
- Keep the plan (plan_update) current as pieces move between roles, so the person can see who's on what.`;
}

export function teamText(team, ownModel) {
  if (!team?.on) return "Team: off.";
  return `Team: on. Roles: ${team.roles.map((id) => `${id}${team.models?.[id] ? ` (${team.models[id]})` : ` (${ownModel}, the lead's own)`}`).join(", ")}.`;
}

export const ROLE_LIST = () => ROLES.map((r) => `${r.id}: ${r.label}, ${r.job}${r.write ? "" : " (looks, doesn't edit)"}; suggested model ${r.rec}`).join("\n");
