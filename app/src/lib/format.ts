// Formatting commands for the Markdown editor, used by its formatting bar and
// keyboard shortcuts. Everything writes plain Markdown, so files stay readable
// anywhere (Obsidian, any text editor).
import { EditorSelection, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { indentLess, indentMore, redo, undo } from "@codemirror/commands";
import { startCompletion } from "@codemirror/autocomplete";

// ---------- inline marks ----------
export type Mark = "**" | "*" | "~~" | "`" | "==";

/** Bold, italic, strikethrough, code or highlight around the selection, or off
 *  again if it's already there. With nothing selected it works on the word
 *  under the cursor, or leaves the cursor between a new pair of marks. */
export function toggleMark(view: EditorView, mark: Mark) {
  const { state } = view;
  const n = mark.length;
  const tr = state.changeByRange((range) => {
    let { from, to } = range;
    if (from === to) {
      const w = state.wordAt(from);
      if (w) ({ from, to } = w);
    }
    const text = state.sliceDoc(from, to);
    // marks inside the selection: **bold** → bold
    if (text.length >= 2 * n && text.startsWith(mark) && text.endsWith(mark) && !(mark === "*" && text.startsWith("**") && !text.startsWith("***"))) {
      return { changes: { from, to, insert: text.slice(n, -n) }, range: EditorSelection.range(from, to - 2 * n) };
    }
    // marks just around it
    if (state.sliceDoc(from - n, from) === mark && state.sliceDoc(to, to + n) === mark && !(mark === "*" && state.sliceDoc(from - 2, from) === "**" && state.sliceDoc(from - 3, from) !== "***")) {
      return { changes: [{ from: from - n, to: from, insert: "" }, { from: to, to: to + n, insert: "" }], range: EditorSelection.range(from - n, to - n) };
    }
    if (from === to) return { changes: { from, insert: mark + mark }, range: EditorSelection.cursor(from + n) };
    return { changes: [{ from, insert: mark }, { from: to, insert: mark }], range: EditorSelection.range(from + n, to + n) };
  });
  view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: "input" }));
  view.focus();
  return true;
}

/** Which inline marks wrap the cursor or selection (for the bar's on states). */
export function activeMarks(state: EditorState): Set<Mark> {
  const out = new Set<Mark>();
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  if (state.doc.lineAt(to).number !== line.number) return out;
  const a = from - line.from, b = to - line.from;
  const text = line.text;
  const inside = (re: RegExp) => {
    for (const m of text.matchAll(re)) {
      const s = m.index!, e = s + m[0].length;
      if (s <= a && b <= e) return true;
    }
    return false;
  };
  if (inside(/\*\*[^*\n]+?\*\*/g)) out.add("**");
  if (inside(/(?<!\*)\*(?!\*)[^*\n]+?(?<!\*)\*(?!\*)/g)) out.add("*");
  if (inside(/~~[^~\n]+?~~/g)) out.add("~~");
  if (inside(/`[^`\n]+?`/g)) out.add("`");
  if (inside(/==[^=\n]+?==/g)) out.add("==");
  return out;
}

// ---------- blocks: paragraph, headings, lists, quote ----------
export type Block = "p" | "h1" | "h2" | "h3" | "bullet" | "number" | "task" | "quote";
const PREFIX = /^(\s*)(?:(#{1,6})\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)?/;

/** The kind of block the cursor's line is. */
export function blockAt(state: EditorState): Block {
  const t = state.doc.lineAt(state.selection.main.head).text;
  const h = /^\s*(#{1,6})\s/.exec(t);
  if (h) return h[1].length === 1 ? "h1" : h[1].length === 2 ? "h2" : "h3";
  if (/^\s*[-*+]\s+\[[ xX]\]/.test(t)) return "task";
  if (/^\s*[-*+]\s/.test(t)) return "bullet";
  if (/^\s*\d+[.)]\s/.test(t)) return "number";
  if (/^\s*>/.test(t)) return "quote";
  return "p";
}

/** Turn the selected lines into a heading, list, quote or plain paragraph.
 *  Choosing what a line already is turns it back into a paragraph. */
export function setBlock(view: EditorView, kind: Block) {
  const { state } = view;
  const target = blockAt(state) === kind && kind !== "p" ? "p" : kind;
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number;
  const changes = [];
  let n = 1;
  for (let i = first; i <= last; i++) {
    const line = state.doc.line(i);
    if (!line.text.trim() && first !== last) continue;
    const m = PREFIX.exec(line.text)!;
    const indent = target.startsWith("h") ? "" : m[1];
    const prefix =
      target === "h1" ? "# " : target === "h2" ? "## " : target === "h3" ? "### " :
      target === "bullet" ? "- " : target === "number" ? `${n++}. ` : target === "task" ? "- [ ] " : target === "quote" ? "> " : "";
    changes.push({ from: line.from, to: line.from + m[0].length, insert: indent + prefix });
  }
  view.dispatch({ changes, scrollIntoView: true, userEvent: "input" });
  view.focus();
  return true;
}

// ---------- inserts ----------
/** Insert text on its own line(s) at the cursor, and put the cursor at `cursorAt` within it. */
function insertBlock(view: EditorView, text: string, cursorAt = text.length) {
  const { state } = view;
  const pos = state.selection.main.to;
  const line = state.doc.lineAt(pos);
  const before = line.text.trim() ? "\n\n" : "";
  const at = line.text.trim() ? line.to : line.from;
  const insert = before + text + "\n";
  view.dispatch({ changes: { from: at, to: line.text.trim() ? at : line.to, insert }, selection: { anchor: at + before.length + cursorAt }, scrollIntoView: true, userEvent: "input" });
  view.focus();
  return true;
}

/** A footnote: [^n] at the cursor and "[^n]: " at the end of the page, where the cursor goes. */
export function insertFootnote(view: EditorView) {
  const { state } = view;
  const doc = state.doc.toString();
  const used = [...doc.matchAll(/\[\^(\d+)\]/g)].map((m) => Number(m[1]));
  const n = (used.length ? Math.max(...used) : 0) + 1;
  const ref = `[^${n}]`;
  const pos = state.selection.main.to;
  const end = doc.length;
  const tail = doc.endsWith("\n\n") ? "" : doc.endsWith("\n") ? "\n" : "\n\n";
  const note = `${tail}${ref}: `;
  view.dispatch({
    changes: [{ from: pos, insert: ref }, { from: end, insert: note }],
    selection: { anchor: end + ref.length + note.length },
    scrollIntoView: true,
    userEvent: "input",
  });
  view.focus();
  return true;
}

/** [text](url) around the selection, with "url" selected to type over. */
export function insertLink(view: EditorView) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const text = state.sliceDoc(from, to) || "link text";
  const insert = `[${text}](url)`;
  const urlAt = from + text.length + 3;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: urlAt, head: urlAt + 3 }, userEvent: "input" });
  view.focus();
  return true;
}

/** [[ ]] around the selection, or an empty one with page suggestions open. */
export function insertWikilink(view: EditorView) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const text = state.sliceDoc(from, to);
  view.dispatch({ changes: { from, to, insert: `[[${text}]]` }, selection: { anchor: from + 2 + text.length }, userEvent: "input" });
  view.focus();
  if (!text) startCompletion(view);
  return true;
}

export const insertTable = (view: EditorView) =>
  insertBlock(view, "| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |", 2);
export const insertRule = (view: EditorView) => insertBlock(view, "---");
export function insertCodeBlock(view: EditorView) {
  const { state } = view;
  const { from, to } = state.selection.main;
  if (from !== to) {
    const a = state.doc.lineAt(from), b = state.doc.lineAt(to);
    view.dispatch({ changes: [{ from: a.from, insert: "```\n" }, { from: b.to, insert: "\n```" }], userEvent: "input" });
    view.focus();
    return true;
  }
  return insertBlock(view, "```\n\n```", 4);
}

/** Inline marks and block prefixes off the selected lines. */
export function clearFormatting(view: EditorView) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const a = state.doc.lineAt(from), b = state.doc.lineAt(to);
  const lines = state.sliceDoc(a.from, b.to).split("\n").map((l) =>
    l.replace(PREFIX, (_, indent) => indent).replace(/(\*\*|__|~~|==)(.+?)\1/g, "$2").replace(/(?<![*\w])\*(?!\*)(.+?)\*/g, "$1").replace(/`([^`]+)`/g, "$1"),
  );
  view.dispatch({ changes: { from: a.from, to: b.to, insert: lines.join("\n") }, userEvent: "input" });
  view.focus();
  return true;
}

export const indent = (view: EditorView) => { indentMore(view); view.focus(); return true; };
export const outdent = (view: EditorView) => { indentLess(view); view.focus(); return true; };
export const doUndo = (view: EditorView) => { undo(view); view.focus(); return true; };
export const doRedo = (view: EditorView) => { redo(view); view.focus(); return true; };
