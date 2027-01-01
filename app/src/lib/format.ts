// Formatting commands for the Markdown editor, used by its formatting bar and
// keyboard shortcuts. Everything writes plain Markdown, so files stay readable
// anywhere (Obsidian, any text editor).
import { type Annotation, ChangeSet, EditorSelection, type EditorState, StateEffect, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { indentLess, indentMore, isolateHistory, redo, undo } from "@codemirror/commands";
import { startCompletion } from "@codemirror/autocomplete";
import { findToggles, HEADER, keptMarks } from "./toggles";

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

// inside a toggle list, formatting works on what follows its `>` marks
const toggleMarks = (state: EditorState) => keptMarks(state.doc.toString().split("\n"));

/** How much of line `n` (from 1) is toggle marks: 0 outside a toggle, -1 on a title. */
export function keptAt(state: EditorState, n: number) {
  return /^\s*>/.test(state.doc.line(n).text) ? toggleMarks(state).get(n - 1) ?? 0 : 0;
}

/** The private toggle that line `n` (from 1) is the title or the sealed row of. */
const sealedAt = (state: EditorState, n: number) =>
  findToggles(state.doc.toString().split("\n")).find((t) => t.kind === "private" && (t.start === n - 1 || t.end === n - 1));

/** The marks a new line needs to stay inside the toggle the cursor is in ("" outside one). */
export function marksAt(state: EditorState, n: number) {
  const beside = sealedAt(state, n);
  if (beside) return "> ".repeat(beside.depth - 1);
  const kept = keptAt(state, n);
  const text = state.doc.line(n).text;
  // on a title, new lines go inside that toggle
  const marks = kept > 0 ? text.slice(0, kept) : kept < 0 ? HEADER.exec(text)?.[1] ?? "" : "";
  return marks ? `${marks.trimEnd()} ` : "";
}

/** The kind of block the cursor's line is. */
export function blockAt(state: EditorState): Block {
  const line = state.doc.lineAt(state.selection.main.head);
  const kept = keptAt(state, line.number);
  if (kept < 0) return "p";
  const t = line.text.slice(kept);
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
  const marks = toggleMarks(state);
  let n = 1;
  for (let i = first; i <= last; i++) {
    const line = state.doc.line(i);
    const kept = marks.get(i - 1) ?? 0;
    if (kept < 0) continue;
    const rest = line.text.slice(kept);
    if (!rest.trim() && first !== last) continue;
    const m = PREFIX.exec(rest)!;
    const indent = target.startsWith("h") ? "" : m[1];
    const prefix =
      target === "h1" ? "# " : target === "h2" ? "## " : target === "h3" ? "### " :
      target === "bullet" ? "- " : target === "number" ? `${n++}. ` : target === "task" ? "- [ ] " : target === "quote" ? "> " : "";
    changes.push({ from: line.from + kept, to: line.from + kept + m[0].length, insert: indent + prefix });
  }
  // a cursor waiting where a marker goes (an empty line) ends up after it, ready to type
  const set = state.changes(changes);
  view.dispatch({ changes: set, ...(from === to ? { selection: { anchor: set.mapPos(from, 1) } } : {}), scrollIntoView: true, userEvent: "input" });
  view.focus();
  return true;
}

// ---------- inserts ----------
/** Insert text on its own line(s) at the cursor, and put the cursor at `cursorAt` within it. */
function insertBlock(view: EditorView, text: string, cursorAt = text.length) {
  const { state } = view;
  const pos = state.selection.main.to;
  const line = state.doc.lineAt(pos);
  const sealed = sealedAt(state, line.number);
  if (sealed) return insertBeside(view, line.number, marksAt(state, line.number), sealed.start === line.number - 1, text, cursorAt);
  const mark = marksAt(state, line.number);
  if (mark) return insertInToggle(view, line.number, mark, text, cursorAt);
  const before = line.text.trim() ? "\n\n" : "";
  const at = line.text.trim() ? line.to : line.from;
  const insert = before + text + "\n";
  view.dispatch({ changes: { from: at, to: line.text.trim() ? at : line.to, insert }, selection: { anchor: at + before.length + cursorAt }, scrollIntoView: true, userEvent: "input" });
  view.focus();
  return true;
}

/** Above or below a private toggle (the cursor rests on its edges), never between its two lines. */
function insertBeside(view: EditorView, n: number, mark: string, above: boolean, text: string, cursorAt: number) {
  const { state } = view;
  const line = state.doc.line(n);
  const blank = mark.trimEnd();
  const block = text.split("\n").map((l) => mark + l).join("\n");
  const other = above ? (n > 1 ? state.doc.line(n - 1).text : "") : n < state.doc.lines ? state.doc.line(n + 1).text : "";
  const busy = !!other.replace(/^(\s*>)+/, "").trim();
  const before = above ? (busy ? `${blank}\n` : "") : `\n${blank}\n`;
  const after = above ? `\n${blank}\n` : busy ? `\n${blank}` : "";
  const from = above ? line.from : line.to;
  const marks = text.slice(0, cursorAt).split("\n").length;
  view.dispatch({ changes: { from, insert: before + block + after }, selection: { anchor: from + before.length + cursorAt + marks * mark.length }, scrollIntoView: true, userEvent: "input" });
  view.focus();
  return true;
}

/** The same inside a toggle: every line gets the toggle's marks, so it stays in there. */
function insertInToggle(view: EditorView, n: number, mark: string, text: string, cursorAt: number) {
  const { state } = view;
  const line = state.doc.line(n);
  const title = keptAt(state, n) < 0;
  const used = title || !!line.text.slice(keptAt(state, n)).trim();
  const blank = mark.trimEnd();
  const block = text.split("\n").map((l) => mark + l).join("\n");
  const before = used ? (title ? "\n" : `\n${blank}\n`) : "";
  const next = n < state.doc.lines ? state.doc.line(n + 1).text : "";
  // a table or rule directly above more text would take it in, or turn it into a heading
  const after = next.startsWith(blank) && next.slice(blank.length).trim() ? `\n${blank}` : "";
  const from = used ? line.to : line.from;
  const marksBefore = text.slice(0, cursorAt).split("\n").length;
  view.dispatch({ changes: { from, to: line.to, insert: before + block + after }, selection: { anchor: from + before.length + cursorAt + marksBefore * mark.length }, scrollIntoView: true, userEvent: "input" });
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
/** Runs a command that changes the page in several steps as one step, so that one undo reverses it.
 *  The commands see a stand-in view; each change still passes the editor's own guards. */
export function asOne(view: EditorView, run: (v: EditorView) => unknown, annotations: Annotation<unknown>[] = []) {
  let state = view.state;
  let changes = ChangeSet.empty(state.doc.length);
  let effects: readonly StateEffect<unknown>[] = [];
  run({
    get state() { return state; },
    dom: view.dom,
    focus() {},
    dispatch(spec: TransactionSpec) {
      const tr = state.update(spec);
      changes = changes.compose(tr.changes);
      effects = [...StateEffect.mapEffects(effects, tr.changes), ...tr.effects];
      state = tr.state;
    },
  } as unknown as EditorView);
  // "private": already checked step by step, so not to be checked again
  // (and what is typed next is a step of its own)
  view.dispatch({ changes, selection: state.selection, effects, annotations: [isolateHistory.of("full"), ...annotations], userEvent: "private", scrollIntoView: true });
  view.focus();
}

export const insertRule = (view: EditorView) => { asOne(view, addRule); return true; };

function addRule(view: EditorView) {
  insertBlock(view, "---");
  // carry on below the rule: typing on its line would stop it being one
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  if (!/---$/.test(line.text)) return true;
  const mark = marksAt(state, line.number);
  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  const free = next && (mark ? next.text.trim() === mark.trim() : !next.text.trim());
  const insert = free ? (mark && !next.text.endsWith(" ") ? " " : "") : `\n${mark}`;
  const at = free ? next.to : line.to;
  view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: "input", scrollIntoView: true });
  // `---` straight under text would turn that text into a heading in other Markdown apps
  const above = line.number > 1 ? view.state.doc.line(line.number - 1).text : "";
  if (above.replace(/^(\s*>)+/, "").trim()) view.dispatch({ changes: { from: line.from, insert: `${mark.trimEnd()}\n` }, userEvent: "input" });
  return true;
}
export function insertCodeBlock(view: EditorView) {
  const { state } = view;
  const { from, to } = state.selection.main;
  if (from !== to) {
    const a = state.doc.lineAt(from), b = state.doc.lineAt(to);
    const mark = marksAt(state, a.number);
    view.dispatch({ changes: [{ from: a.from, insert: `${mark}\`\`\`\n` }, { from: b.to, insert: `\n${mark}\`\`\`` }], userEvent: "input" });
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
  const marks = toggleMarks(state);
  const lines = state.sliceDoc(a.from, b.to).split("\n").map((l, i) => {
    const kept = marks.get(a.number - 1 + i) ?? 0;
    if (kept < 0) return l;
    return l.slice(0, kept) + l.slice(kept).replace(PREFIX, (_, indent) => indent).replace(/(\*\*|__|~~|==)(.+?)\1/g, "$2").replace(/(?<![*\w])\*(?!\*)(.+?)\*/g, "$1").replace(/`([^`]+)`/g, "$1");
  });
  view.dispatch({ changes: { from: a.from, to: b.to, insert: lines.join("\n") }, userEvent: "input" });
  view.focus();
  return true;
}

/** Indent or outdent the selected lines of a toggle after its `>` marks; false if none are in one. */
export function shiftInToggle(view: EditorView, out: boolean) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number;
  const marks = toggleMarks(state);
  const changes = [];
  let inside = false;
  for (let i = first; i <= last; i++) {
    const kept = marks.get(i - 1) ?? 0;
    if (kept <= 0) continue;
    inside = true;
    const line = state.doc.line(i);
    const at = line.from + kept;
    if (!out) changes.push({ from: at, insert: "\t" });
    else {
      const lead = /^(\t| {1,4})/.exec(line.text.slice(kept));
      if (lead) changes.push({ from: at, to: at + lead[0].length });
    }
  }
  if (inside) view.dispatch({ changes, userEvent: "input" });
  return inside;
}

export const indent = (view: EditorView) => { if (!shiftInToggle(view, false)) indentMore(view); view.focus(); return true; };
export const outdent = (view: EditorView) => { if (!shiftInToggle(view, true)) indentLess(view); view.focus(); return true; };
export const doUndo = (view: EditorView) => { undo(view); view.focus(); return true; };
export const doRedo = (view: EditorView) => { redo(view); view.focus(); return true; };
