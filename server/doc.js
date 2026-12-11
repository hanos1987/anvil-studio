// Doc mode: one rich-text document, like a blank Word page. Stored as clean
// HTML. Every top-level block carries a data-bid id (d1, d2, ...) so the PM can
// point at "the second paragraph" the same way it points at page elements.
import { parseHTML } from "linkedom";

const BID = "data-bid";
const BLOCKS = new Set(["p", "h1", "h2", "h3", "h4", "ul", "ol", "blockquote", "pre", "hr", "figure", "table"]);
const ALLOWED = new Set([
  "p", "h1", "h2", "h3", "h4", "ul", "ol", "li", "blockquote", "pre", "code", "hr", "br",
  "strong", "b", "em", "i", "u", "s", "strike", "del", "mark", "sub", "sup", "span",
  "a", "img", "figure", "figcaption", "table", "thead", "tbody", "tr", "th", "td",
]);
const ATTRS = { a: ["href", "title"], img: ["src", "alt", "title", "width", "height"], td: ["colspan", "rowspan"], th: ["colspan", "rowspan"] };
const DROP_WITH_CONTENT = new Set(["script", "style", "iframe", "object", "embed", "noscript", "template", "head", "title", "meta", "link", "svg", "math", "form", "input", "button", "select", "textarea"]);

export const BLANK = '<p data-bid="d1"><br></p>';

export function freshDoc() {
  return { title: "Untitled document", html: BLANK, nextId: 2 };
}

function body(html) {
  return parseHTML(`<!DOCTYPE html><html><body>${html || ""}</body></html>`).document;
}

function safeUrl(url, isImg) {
  const u = String(url || "").trim();
  if (!u) return null;
  if (/^(https?:|mailto:|#|\/|\.\/|assets\/|api\/)/i.test(u) || !/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (isImg && /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(u)) return u;
  return null;
}

// Allow-list cleaner: the doc is shown inside Studio itself, so nothing that
// can run code gets through, whoever wrote it (the person, a paste or the PM).
function clean(node, doc) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === 3) continue;
    if (child.nodeType !== 1) {
      child.remove();
      continue;
    }
    const tag = child.tagName.toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) {
      child.remove();
      continue;
    }
    if (tag === "div" || tag === "section" || tag === "article") {
      // Treat stray wrappers as paragraphs (browsers make divs on Enter).
      const p = doc.createElement("p");
      while (child.firstChild) p.appendChild(child.firstChild);
      child.replaceWith(p);
      clean(p, doc);
      continue;
    }
    if (!ALLOWED.has(tag)) {
      clean(child, doc);
      while (child.firstChild) child.parentNode.insertBefore(child.firstChild, child);
      child.remove();
      continue;
    }
    const keep = ATTRS[tag] || [];
    for (const a of [...child.attributes]) {
      const n = a.name.toLowerCase();
      if (n === BID || keep.includes(n)) continue;
      child.removeAttribute(a.name);
    }
    for (const n of ["href", "src"]) {
      if (!child.hasAttribute(n)) continue;
      const v = safeUrl(child.getAttribute(n), tag === "img");
      if (v) child.setAttribute(n, v);
      else child.removeAttribute(n);
    }
    if (tag === "a" && child.hasAttribute("href")) child.setAttribute("rel", "noopener");
    if (tag === "img" && !child.hasAttribute("src")) {
      child.remove();
      continue;
    }
    clean(child, doc);
  }
}

// Clean, wrap loose inline content in paragraphs, and give every block a
// unique id. Returns the stored HTML.
export function normalize(html, d) {
  const doc = body(html);
  const b = doc.body;
  clean(b, doc);
  // Loose text and inline nodes at the top level go into paragraphs.
  let run = null;
  for (const n of [...b.childNodes]) {
    const isBlock = n.nodeType === 1 && BLOCKS.has(n.tagName.toLowerCase());
    if (isBlock) {
      run = null;
      if (n.tagName.toLowerCase() === "li") continue;
      continue;
    }
    if (n.nodeType === 3 && !n.textContent.trim()) {
      if (!run) n.remove();
      else run.appendChild(n);
      continue;
    }
    if (!run) {
      run = doc.createElement("p");
      b.insertBefore(run, n);
    }
    run.appendChild(n);
  }
  const seen = new Set();
  for (const el of [...b.children]) {
    for (const inner of el.querySelectorAll(`[${BID}]`)) inner.removeAttribute(BID);
    let id = el.getAttribute(BID);
    if (!id || seen.has(id) || !/^d\d+$/.test(id)) {
      id = `d${d.nextId++}`;
      el.setAttribute(BID, id);
    }
    seen.add(id);
    const n = Number(id.slice(1));
    if (n >= d.nextId) d.nextId = n + 1;
  }
  if (!b.children.length) {
    b.innerHTML = `<p ${BID}="d${d.nextId++}"><br></p>`;
  }
  return b.innerHTML;
}

export function set(d, html) {
  d.html = normalize(html, d);
}

function textOf(el) {
  return (el.textContent || "").replace(/\s+/g, " ").trim();
}

// The doc as a short list of blocks, for the PM and get_state.
export function outline(d, max = 200) {
  const b = body(d.html).body;
  const lines = [];
  for (const el of b.children) {
    const tag = el.tagName.toLowerCase();
    let t = textOf(el);
    if (tag === "img" || (!t && el.querySelector("img"))) t = `(image) ${el.querySelector("img")?.getAttribute("alt") || ""}`.trim();
    if (tag === "hr") t = "(line)";
    if (t.length > max) t = t.slice(0, max - 1) + "…";
    lines.push(`[${el.getAttribute(BID)}] ${tag}: ${t || "(empty)"}`);
  }
  return lines.join("\n");
}

export function stats(d) {
  const b = body(d.html).body;
  const words = textOf(b).split(" ").filter(Boolean).length;
  return { blocks: b.children.length, words };
}

export function blockHtml(d, id) {
  const el = body(d.html).body.querySelector(`[${BID}="${id}"]`);
  if (!el) throw new Error(`No block ${id} in the document. Call doc_get to see the block ids.`);
  return el.outerHTML.replace(/ data-bid="d\d+"/g, "");
}

// Edit the doc's DOM, then normalize it back into storage.
export function edit(d, fn) {
  const doc = body(d.html);
  const result = fn(doc.body, doc);
  d.html = normalize(doc.body.innerHTML, d);
  return result;
}

export function findBlock(root, id) {
  const el = root.querySelector(`[${BID}="${id}"]`);
  if (!el) throw new Error(`No block ${id} in the document. Call doc_get to see the block ids.`);
  return el;
}

export function fragment(doc, html) {
  const box = doc.createElement("div");
  box.innerHTML = html;
  return [...box.childNodes];
}

export function stripIds(html) {
  return String(html).replace(/ data-bid="d\d+"/g, "");
}

// ---- export ----

export function toHtmlFile(d) {
  const title = String(d.title || "Document").replace(/[<&]/g, (c) => ({ "<": "&lt;", "&": "&amp;" })[c]);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  body { max-width: 760px; margin: 48px auto; padding: 0 24px; font: 16px/1.6 Georgia, "Times New Roman", serif; color: #1a1a1a; }
  img { max-width: 100%; }
  blockquote { border-left: 3px solid #ccc; margin-left: 0; padding-left: 14px; color: #555; }
  pre { background: #f4f4f4; padding: 10px; overflow: auto; }
  table { border-collapse: collapse; } td, th { border: 1px solid #ccc; padding: 4px 8px; }
</style>
</head>
<body>
${stripIds(d.html)}
</body>
</html>
`;
}

function mdInline(node) {
  let out = "";
  for (const n of node.childNodes) {
    if (n.nodeType === 3) {
      out += n.textContent.replace(/\s+/g, " ").replace(/([*_`[\]\\])/g, "\\$1");
      continue;
    }
    if (n.nodeType !== 1) continue;
    const tag = n.tagName.toLowerCase();
    const inner = mdInline(n);
    if (tag === "strong" || tag === "b") out += inner.trim() ? `**${inner}**` : inner;
    else if (tag === "em" || tag === "i") out += inner.trim() ? `*${inner}*` : inner;
    else if (tag === "s" || tag === "strike" || tag === "del") out += `~~${inner}~~`;
    else if (tag === "code") out += "`" + n.textContent + "`";
    else if (tag === "a") out += `[${inner}](${n.getAttribute("href") || ""})`;
    else if (tag === "img") out += `![${n.getAttribute("alt") || ""}](${n.getAttribute("src") || ""})`;
    else if (tag === "br") out += "  \n";
    else out += inner;
  }
  return out;
}

function mdList(el, depth) {
  const ordered = el.tagName.toLowerCase() === "ol";
  let i = 1;
  const lines = [];
  for (const li of el.children) {
    if (li.tagName.toLowerCase() !== "li") continue;
    const nested = [...li.children].filter((c) => ["ul", "ol"].includes(c.tagName.toLowerCase()));
    const copy = li.cloneNode(true);
    for (const c of [...copy.children]) if (["ul", "ol"].includes(c.tagName.toLowerCase())) c.remove();
    lines.push(`${"  ".repeat(depth)}${ordered ? `${i++}.` : "-"} ${mdInline(copy).trim()}`);
    for (const n of nested) lines.push(mdList(n, depth + 1));
  }
  return lines.join("\n");
}

export function toMarkdown(d) {
  const b = body(d.html).body;
  const parts = [];
  for (const el of b.children) {
    const tag = el.tagName.toLowerCase();
    if (/^h[1-4]$/.test(tag)) parts.push(`${"#".repeat(Number(tag[1]))} ${mdInline(el).trim()}`);
    else if (tag === "ul" || tag === "ol") parts.push(mdList(el, 0));
    else if (tag === "blockquote") parts.push(mdInline(el).trim().split("\n").map((l) => `> ${l}`).join("\n"));
    else if (tag === "pre") parts.push("```\n" + el.textContent.replace(/\n$/, "") + "\n```");
    else if (tag === "hr") parts.push("---");
    else {
      const t = mdInline(el).trim();
      if (t) parts.push(t);
    }
  }
  return parts.join("\n\n") + "\n";
}

export function fileName(d, ext) {
  const base = String(d.title || "document").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "document";
  return `${base}.${ext}`;
}

// ---- import: Markdown or plain text into document HTML ----

function escHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

function mdInlineToHtml(text) {
  const codes = [];
  let s = escHtml(text).replace(/`([^`]+)`/g, (m, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = s
    .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, '<img src="$2" alt="$1">')
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (m, a, b) => `<strong>${a || b}</strong>`)
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/(^|\W)_([^_\s][^_]*)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<s>$1</s>");
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => `<code>${codes[i]}</code>`);
}

export function markdownToHtml(md) {
  const lines = String(md).replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let para = [];
  let list = null; // { tag, items }
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(mdInlineToHtml).join("<br>")}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${mdInlineToHtml(i)}</li>`).join("")}</${list.tag}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(```|~~~)/);
    if (fence) {
      flushPara();
      flushList();
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) code.push(lines[i]);
      out.push(`<pre><code>${escHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/))) {
      flushPara();
      flushList();
      const n = Math.min(m[1].length, 4);
      out.push(`<h${n}>${mdInlineToHtml(m[2])}</h${n}>`);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara();
      flushList();
      out.push("<hr>");
    } else if ((m = line.match(/^\s*>\s?(.*)$/))) {
      flushPara();
      flushList();
      out.push(`<blockquote>${mdInlineToHtml(m[1])}</blockquote>`);
    } else if ((m = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/))) {
      flushPara();
      const tag = /\d/.test(m[1]) ? "ol" : "ul";
      if (list && list.tag !== tag) flushList();
      if (!list) list = { tag, items: [] };
      list.items.push(m[2].replace(/^\[( |x)\]\s*/i, (c) => (/x/i.test(c) ? "☑ " : "☐ ")));
    } else if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += " " + line.trim();
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return out.join("\n");
}

export function textToHtml(text) {
  return String(text)
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

export function isBlank(d) {
  return /^<p data-bid="d\d+"><br><\/p>$/.test(d.html) || !body(d.html).body.textContent.trim() && !/<img/i.test(d.html);
}
