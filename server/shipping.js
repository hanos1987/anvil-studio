// Shipping rules: how to publish a web app (or a mobile app) from this
// install. The PM and leads read them with the shipping_rules command before
// any deploy, so they cost nothing on ordinary turns.
//
// Set in the env file:
//   STUDIO_HOSTING        this_server | other | mobile (comma-separate to combine, e.g. "other,mobile")
//   STUDIO_DOMAIN         the domain this computer's nginx serves (this_server)
//   STUDIO_HOSTING_NOTES  free text: where the live site really is and how to reach it (other)
// Keep the real values in the env file only, never in code or docs.

const NGINX_RULES = (domain, where) => `The nginx pattern (${where}):
1. Run the app as its own systemd service bound to 127.0.0.1 (or the private address the proxy reaches) on a port nothing else uses. Check with \`ss -tlnp\` first; never guess a port.
2. Read the WHOLE live nginx site file before touching it. It's shared and serves other real services (possibly Studio itself): only ADD a new \`location /<name>/ { proxy_pass http://<host>:<port>/; ... }\` block. Never remove or reorder what's there, and back the file up first.
3. Run \`nginx -t\` before reloading, then \`systemctl reload nginx\`. Never \`restart\`: that drops every other site's live connections.
4. The proxy strips the \`/<name>/\` prefix, so the app must use RELATIVE links, redirects, API and websocket URLs everywhere, never an absolute path like \`/login\`. An absolute path silently breaks the moment the app sits under a subpath.
5. Verify by fetching the real public URL (https://${domain || "<domain>"}/<name>/) once it's live, not just the local port. That's the only way to know the subpath works end to end.`;

function webRules(kind) {
  const domain = (process.env.STUDIO_DOMAIN || "").trim();
  const notes = (process.env.STUDIO_HOSTING_NOTES || "").trim();
  if (kind === "this_server") {
    if (!domain) return "Web apps: the person chose to host them on this computer, but STUDIO_DOMAIN isn't set, so you don't know which domain it serves. Ask for the real domain before assuming any nginx file or URL; don't guess one.";
    return `Web apps: ship them as a real subpath at ${domain}/<name>/ on this computer, which serves ${domain} through nginx with a certificate for the whole domain. Not a bare localhost link with no real deploy.\n${NGINX_RULES(domain, "on this computer")}`;
  }
  if (notes) return `Web apps are hosted somewhere other than this computer's own nginx. The person's notes on the setup:\n${notes}\nFollow those notes for where things go and how to reach that machine. Wherever nginx serves the site, the same rules apply.\n${NGINX_RULES(domain, "on the machine that serves the site")}`;
  return "Web apps are hosted somewhere other than this computer's own nginx, and the person hasn't said where yet. Ask for the real deployment target (domain, server or hosting provider) before any shipping work; don't assume a setup exists here.";
}

const MOBILE = `Mobile apps (Play Store / App Store):
- Android: check what's really installed first (\`java -version\`, \`sdkmanager --version\`, a Gradle wrapper in the project) and install what's missing (a JDK, the Android command-line tools via sdkmanager and their licenses, Gradle). A release-signing keystore can be made fresh with keytool; no person is needed for the key itself, but say where it is and that they must back it up.
- Steps only the person can do: a Play Console developer account (a one-time fee and identity verification), and the very FIRST upload of each app, which has to go through the Play Console website by hand; the API only handles updates after that. New personal developer accounts also need a closed-testing phase with a minimum number of testers before the first public release. After the account and the first manual upload, later updates can be automated end to end (edits.insert, edits.bundles.upload, edits.tracks.update, edits.commit) with a service account that has Android Publisher API access.
- iOS needs a Mac with Xcode, or a cloud Mac build service. If neither is set up here, say so plainly and ask what they have, rather than attempting a build that can't work.
- If they haven't said, ask which platform (Android, iOS or both) and whether they already have a developer account before starting.`;

export function shippingRules() {
  const kinds = String(process.env.STUDIO_HOSTING || "")
    .split(/[,\s]+/)
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
  const parts = [];
  const web = kinds.find((k) => k === "this_server" || k === "other");
  if (web) parts.push(webRules(web));
  if (kinds.includes("mobile") || kinds.includes("mobile_app_store")) parts.push(MOBILE);
  if (!web) parts.push("Web apps: this install hasn't said where web apps get hosted (STUDIO_HOSTING isn't set). Ask the person where it should go live (this computer, another server, a hosting provider) before any shipping work. If it's an nginx server, these rules hold:\n" + NGINX_RULES("", "wherever nginx serves the site"));
  if (!parts.some((p) => p.startsWith("Mobile"))) parts.push("Mobile apps: if they ask to publish one, check what's installed (JDK, Android SDK; a Mac with Xcode for iOS) before assuming anything, and say plainly which steps are theirs: a developer account, and the first store upload by hand.");
  return parts.join("\n\n") + "\n\nAlways: say before you start what you'll change on a live server, and after, give the real URL you checked.";
}
