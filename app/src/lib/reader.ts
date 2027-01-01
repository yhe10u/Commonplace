// Markdown → HTML for the reader view. Small on purpose: it covers what
// Commonplace's editor writes (headings, lists, tasks, quotes, code, tables,
// footnotes, [[links]], ![[embeds]], ==highlight==) and escapes everything
// else, so nothing in a note can run as code or load from anywhere unexpected.

import { HEADER, isSealedLine, visibleText } from "./toggles";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const safeUrl = (u: string) => (/^(https?:\/\/|mailto:)/i.test(u.trim()) ? esc(u.trim()) : null);
const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

interface Ctx { fn: Map<string, number>; defs: Map<string, string>; embeds: boolean; images: boolean }

/** Inline formatting. `s` is raw text; the result is safe HTML. */
function inline(s: string, cx: Ctx): string {
  const keep: string[] = [];
  const stash = (html: string) => `\u0000${keep.push(html) - 1}\u0000`;
  // code spans first, so their contents stay literal
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _t, code) => stash(`<code>${esc(code.trim())}</code>`));
  s = esc(s);
  // [[Target|label]], [[Target#Heading]]  (escaped brackets are unchanged by esc)
  s = s.replace(/\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]/g, (_m, t: string, label?: string) => {
    const shown = label ?? t.replace(/#\^?.*$/, (x) => (x.startsWith("#^") ? "" : ` › ${x.slice(1)}`));
    return stash(`<a class="wl" data-t="${t.trim()}">${shown}</a>`);
  });
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt: string, url: string) => { const u = safeUrl(url); return u ? stash(cx.images ? `<img src="${u}" alt="${alt}" loading="lazy">` : `<a href="${u}">${alt || u}</a>`) : m; });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text: string, url: string) => { const u = safeUrl(url); return u ? stash(`<a href="${u}">${text}</a>`) : m; });
  s = s.replace(/\[\^([^\]\s]+)\](?!:)/g, (_m, id: string) => {
    if (!cx.fn.has(id)) cx.fn.set(id, cx.fn.size + 1);
    return stash(`<sup class="fnref"><a data-fn="${id}" id="fnr-${esc(id)}">${cx.fn.get(id)}</a></sup>`);
  });
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, (_m, pre: string, url: string) => `${pre}${stash(`<a href="${url}">${url}</a>`)}`);
  s = s.replace(/\*\*\*([^*]+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  s = s.replace(/\*\*([^*]+?)\*\*|__([^_]+?)__/g, (_m, a, b) => `<strong>${a ?? b}</strong>`);
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, "$1<em>$2</em>");
  s = s.replace(/(^|[^_\w])_([^_\s][^_]*?)_(?![_\w])/g, "$1<em>$2</em>");
  s = s.replace(/~~([^~]+?)~~/g, "<del>$1</del>");
  s = s.replace(/==([^=]+?)==/g, "<mark>$1</mark>");
  s = s.replace(/(^|[\s(])#([\p{L}\p{N}_/-]*\p{L}[\p{L}\p{N}_/-]*)/gu, '$1<span class="rd-tag">#$2</span>');
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => keep[+i]);
}

const indentOf = (line: string) => { const m = line.match(/^[ \t]*/)![0]; return m.replace(/\t/g, "    ").length; };
const LIST = /^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/;
const isTableSep = (l?: string) => !!l && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes("-") && l.includes("|");
const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

function blocks(lines: string[], cx: Ctx): string {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // (three backticks with more after them on the line are inline code, as in the editor)
    const fence = line.match(/^\s*(```+(?![^\n]*`)|~~~+)\s*([\w+-]*)/);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code${fence[2] ? ` class="lang-${esc(fence[2])}"` : ""}>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) { out.push(`<h${h[1].length} id="h-${slug(h[2])}">${inline(h[2], cx)}</h${h[1].length}>`); i++; continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
    if (cx.embeds && /^\s*!\[\[[^\]]+\]\]\s*$/.test(line)) {
      const t = line.trim().slice(3, -2).split("|")[0].trim();
      out.push(`<div class="rd-embed" data-t="${esc(t)}"><div class="rd-embed-h">${esc(t)}</div><div class="rd-embed-b faint">Loading…</div></div>`);
      i++; continue;
    }
    if (/^\s*>/.test(line)) {
      const toggle = HEADER.exec(line);
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]) && !(q.length && /^\s*>[ \t]?\[!(toggle|private)\]/i.test(lines[i]))) q.push(lines[i++].replace(/^\s*>\s?/, ""));
      if (toggle && /^\[!(toggle|private)\]/i.test(q[0])) {
        const title = toggle[3];
        if (toggle[2].toLowerCase() === "toggle") {
          out.push(`<details class="rd-toggle-d"><summary>${inline(title, cx) || "Toggle"}</summary>${blocks(q.slice(1), cx)}</details>`);
          continue;
        }
        const sealed = q[1]?.trim() ?? "";
        const opens = isSealedLine(sealed);
        // the reader puts the real block here; where it can't (an embed), only the title shows
        out.push(opens ? `<div class="rd-private" data-title="${esc(title)}" data-sealed="${esc(sealed)}"></div>` : `<p class="faint">🔒 ${esc(title) || "Private"}</p>`);
        if (q.length > (opens ? 2 : 1)) out.push(`<blockquote>${blocks(q.slice(opens ? 2 : 1), cx)}</blockquote>`);
        continue;
      }
      out.push(`<blockquote>${blocks(q, cx)}</blockquote>`);
      continue;
    }
    if (line.includes("|") && isTableSep(lines[i + 1])) {
      const head = cells(line), al = cells(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : ""));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
      const td = (t: string, c: string, j: number) => `<${t}${al[j] ? ` style="text-align:${al[j]}"` : ""}>${inline(c, cx)}</${t}>`;
      out.push(`<div class="rd-table"><table><thead><tr>${head.map((c, j) => td("th", c, j)).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_, j) => td("td", r[j] ?? "", j)).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    if (LIST.test(line)) {
      const [html, next] = list(lines, i, cx);
      out.push(html); i = next; continue;
    }
    // paragraph: runs until a blank line or the start of another block
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s{0,3}(#{1,6}\s|```|~~~|>)/.test(lines[i]) && !LIST.test(lines[i]) && !/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(lines[i]) && !(lines[i].includes("|") && isTableSep(lines[i + 1]))) para.push(lines[i++]);
    if (!para.length) { para.push(lines[i++]); }
    let text = para.join("\n"), anchor = "";
    const blockId = text.match(/\s\^([\w-]+)\s*$/);
    if (blockId) { text = text.slice(0, blockId.index); anchor = ` id="b-${esc(blockId[1])}"`; }
    out.push(`<p${anchor}>${inline(text, cx).replace(/\n/g, "<br>")}</p>`);
  }
  return out.join("\n");
}

/** One list (and anything nested under it) starting at lines[i]. */
function list(lines: string[], i: number, cx: Ctx): [string, number] {
  const base = indentOf(lines[i]);
  const ordered = /^\s*\d/.test(lines[i]);
  const items: string[] = [];
  while (i < lines.length) {
    const m = lines[i].match(LIST);
    if (!m || indentOf(lines[i]) !== base) {
      if (m && indentOf(lines[i]) > base) {
        const [sub, next] = list(lines, i, cx);
        items[items.length - 1] = (items[items.length - 1] ?? "") + sub; i = next; continue;
      }
      break;
    }
    let text = m[3];
    let task = "";
    const t = text.match(/^\[( |x|X)\]\s+(.*)$/);
    if (t) { task = t[1] === " " ? "todo" : "done"; text = t[2]; }
    i++;
    // continuation lines belong to this item
    while (i < lines.length && lines[i].trim() && !LIST.test(lines[i]) && indentOf(lines[i]) > base) text += "\n" + lines[i++].trim();
    const box = task ? `<span class="rd-check ${task}"></span>` : "";
    items.push(`<li${task ? ` class="task ${task}"` : ""}>${box}<span>${inline(text, cx).replace(/\n/g, "<br>")}</span>`);
  }
  const tag = ordered ? "ol" : "ul";
  return [`<${tag}>${items.map((x) => x + "</li>").join("")}</${tag}>`, i];
}

/** Render a note body for reading. */
/** `images: false` shows pictures as links, so that nothing is fetched until it is clicked. */
export function renderMarkdown(src: string, opts: { embeds?: boolean; images?: boolean } = {}): string {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const cx: Ctx = { fn: new Map(), defs: new Map(), embeds: opts.embeds ?? true, images: opts.images ?? true };
  const body: string[] = [];
  for (const l of lines) {
    const d = l.match(/^\[\^([^\]\s]+)\]:\s*(.*)$/);
    if (d) cx.defs.set(d[1], d[2]); else body.push(l);
  }
  let html = blocks(body, cx);
  if (cx.fn.size) {
    const rows = [...cx.fn.entries()].map(([id, n]) => `<li id="fn-${esc(id)}" value="${n}">${inline(cx.defs.get(id) ?? "", { ...cx, fn: new Map() })} <a class="fnback" data-fnr="${esc(id)}">↩</a></li>`);
    html += `<section class="rd-fn"><hr><ol>${rows.join("")}</ol></section>`;
  }
  return html;
}

/** Words and a reading time, for the reader's header. */
export const readingStats = (src: string) => {
  const words = (visibleText(src).match(/[\p{L}\p{N}'’-]+/gu) ?? []).length;
  return { words, minutes: Math.max(1, Math.round(words / 230)) };
};
