// Toggle lists in the editor: the `> [!toggle]-` marks are drawn as a triangle that folds the
// lines under it; a private one is drawn as its own block (see PrivateBlock).
import { createSignal } from "solid-js";
import { EditorSelection, EditorState, type Extension, Facet, Prec, StateEffect, StateField, type Range, type Text, type TransactionSpec, type Line } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import { completionStatus } from "@codemirror/autocomplete";
import { fences, findToggles, HEADER, markLength, SEALED } from "../lib/toggles";
import { dropCursor, mountPrivate } from "./PrivateBlock";
import { api } from "../lib/api";
import { fail, toast } from "../lib/store";
import { ensureUnlocked } from "./LockUI";

/** Open or close the toggle whose title line starts here. */
export const flipToggle = StateEffect.define<{ at: number; open?: boolean }>({ map: (v, ch) => ({ ...v, at: ch.mapPos(v.at) }) });

const linesOf = (doc: Text) => doc.toString().split("\n");
const toggles = (doc: Text) => findToggles(linesOf(doc));

class Chevron extends WidgetType {
  constructor(readonly open: boolean, readonly empty: boolean) { super(); }
  eq(o: Chevron) { return o.open === this.open && o.empty === this.empty; }
  toDOM(view: EditorView) {
    const el = document.createElement("span");
    const b = el.appendChild(document.createElement("span"));
    b.className = "tg-chev";
    b.textContent = this.open ? "▾" : "▸";
    b.title = this.open ? "Close (⌘↩)" : "Open (⌘↩)";
    b.onmousedown = (e) => {
      e.preventDefault();
      const line = view.state.doc.lineAt(view.posAtDOM(el));
      // a cursor left inside would be typing into text that no longer shows
      view.dispatch({ effects: flipToggle.of({ at: line.from }), ...(this.open ? { selection: { anchor: line.to } } : {}) });
    };
    if (this.empty) { const ph = el.appendChild(document.createElement("span")); ph.className = "tg-ph"; ph.textContent = "Toggle"; }
    return el;
  }
  ignoreEvent() { return true; }
}

/** Where the sealed block drawn by `el` is now, or null if it's gone. A copied block has the same
 *  ciphertext as the one it came from, so its place on screen is what tells them apart. */
function findSealed(view: EditorView, sealed: string, el: HTMLElement) {
  if (!view.dom.isConnected) return null;
  const same = toggles(view.state.doc).filter((t) => t.sealed === sealed);
  const at = el.isConnected ? view.state.doc.lineAt(view.posAtDOM(el)).number - 1 : -1;
  const t = same.find((t) => t.start === at) ?? (same.length === 1 ? same[0] : undefined);
  return t ? { t, head: view.state.doc.line(t.start + 1), body: view.state.doc.line(t.end + 1) } : null;
}

/** How to write inside a private toggle of this editor (its own editor is set up with these). */
export const innerEditor = Facet.define<(onChange: (text: string) => void) => Extension, ((onChange: (text: string) => void) => Extension) | null>({ combine: (v) => v[0] ?? null });
/** Set in the editor inside a private toggle. */
export const inPrivate = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) });

// A backstop. Once the cursor has been in a private toggle, the page takes no typing until the user
// puts the cursor back: WebKit has ways of carrying it out on its own (see dropCursor), and what
// followed would be written unencrypted.
let held = false;
const release = () => { held = false; };
const onCard = (e: Event) => !!(e.target as Element).closest?.(".pt");
document.addEventListener("pointerdown", (e) => {
  if (onCard(e)) held = true;
  else if ((e.target as Element).closest?.(".cm-content")) release();
  // anything else (the formatting bar, say) may leave the cursor where it was: look once it has landed
  else setTimeout(() => { if (!document.activeElement?.closest(".pt, .cm-content")) release(); });
}, true);
// text dragged in from another app arrives without a click, and is meant for where it is dropped
document.addEventListener("drop", (e) => { if (!onCard(e)) release(); }, true);
// the focus landing on the page by itself changes nothing; on any other field or button it releases
document.addEventListener("focusin", (e) => { if (onCard(e)) held = true; else if (!(e.target as Element).classList?.contains("cm-content")) release(); }, true);
const keepOffPage = EditorState.transactionFilter.of((tr) => {
  if (!held || !tr.docChanged || tr.startState.facet(inPrivate)) return tr;
  if (!tr.isUserEvent("input") && !tr.isUserEvent("delete") && !tr.isUserEvent("move")) return tr;
  queueMicrotask(() => toast("Click on the page before typing there."));
  return [];
});

// Every ciphertext a block has held, so that it is known as the same block after it is encrypted
// again, or after an undo puts an earlier one back.
const family = new Map<string, number>();
let families = 0;
const familyOf = (sealed: string) => family.get(sealed) ?? (family.set(sealed, ++families), families);
let leftOpen = new WeakMap<object, Set<number>>(); // per page shown
// locking forgets it, so nothing comes back open by itself after the next unlock
window.addEventListener("cp-before-lock", () => { leftOpen = new WeakMap(); });
let fresh = ""; // the block just made

// The last write into a page by a block's own editor. Typing that goes on without a pause is the
// same undo step, as it is on the page.
let lastWrite: { el: HTMLElement; doc: Text; start: string; at: number } | null = null;
const PAUSE = 1000; // ms: after this long, the next write can be undone by itself

interface Mounted { sealed: () => string; set: (title: string, sealed: string) => void; dispose: () => void }
const mounted = new WeakMap<HTMLElement, Mounted>();

function mount(view: EditorView, el: HTMLElement, startTitle: string, startSealed: string): Mounted {
  const [title, setTitle] = createSignal(startTitle);
  const [sealed, setSealed] = createSignal(startSealed);
  let current = startSealed; // what the page's line holds
  const page = view.state.field(lineage);
  const here = () => (view.dom.isConnected && view.state.field(lineage) === page ? findSealed(view, current, el) : null);
  const opened = () => leftOpen.get(page) ?? (leftOpen.set(page, new Set()), leftOpen.get(page)!);
  const isNew = startSealed === fresh;
  if (isNew) fresh = "";
  const inner = view.state.facet(innerEditor);
  const dispose = mountPrivate(el, {
    get title() { return title(); },
    get sealed() { return sealed(); },
    place: inner ? {
      editor: inner,
      fresh: isNew,
      resized: () => view.requestMeasure(),
      wasOpen: () => opened().has(familyOf(current)),
      keepOpen: (open) => { if (open) opened().add(familyOf(current)); else opened().delete(familyOf(current)); },
      write: (next) => {
        const at = here();
        if (!at) return false;
        const changes: { from: number; to: number; insert: string }[] = [];
        if (next.title !== undefined) {
          const marks = at.head.text.slice(0, at.t.titleAt).replace(/[ \t]+$/, "");
          changes.push({ from: at.head.from, to: at.head.to, insert: `${marks} ${next.title}` });
        }
        const was = current;
        const joined = !!lastWrite && lastWrite.el === el && lastWrite.doc === view.state.doc && Date.now() - lastWrite.at < PAUSE;
        if (next.sealed !== undefined) {
          const from = at.body.from + at.body.text.indexOf(was);
          changes.push({ from, to: from + was.length, insert: next.sealed });
          family.set(next.sealed, familyOf(was));
          if (joined && was !== lastWrite!.start) family.delete(was); // undo can't bring that one back
          current = next.sealed; // before the page is redrawn: updateDOM looks
        }
        // one step for a stretch of typing; checked here, so the guards don't check it again
        view.dispatch({
          changes, filter: false,
          userEvent: joined ? "input.type.compose" : "private",
          annotations: joined ? [] : isolateHistory.of("before"),
        });
        lastWrite = { el, doc: view.state.doc, start: joined ? lastWrite!.start : was, at: Date.now() };
        return true;
      },
      remove: () => {
        release();
        const at = here();
        // the cursor goes where the block was, not back to wherever it last stood on the page
        if (at) view.dispatch({ changes: { from: at.head.from, to: Math.min(view.state.doc.length, at.body.to + 1) }, selection: { anchor: at.head.from }, scrollIntoView: true, userEvent: "private" });
        view.focus();
      },
      leave: (where) => {
        release();
        const at = here();
        if (at) view.dispatch({ selection: { anchor: where === "after" ? at.body.to : at.head.from }, scrollIntoView: true });
        view.focus();
      },
    } : undefined,
  });
  // Redrawn or scrolled far off with the cursor in it (the title counts): the cursor must not be
  // left to fall into the page around it.
  const takeAway = () => {
    if (el.contains(document.activeElement)) dropCursor();
    else if (el.contains(getSelection()?.anchorNode ?? null)) getSelection()!.removeAllRanges();
    dispose();
  };
  return { sealed: () => current, set: (t, s) => { current = s; setTitle(t); setSealed(s); }, dispose: takeAway };
}

class PrivateWidget extends WidgetType {
  constructor(readonly title: string, readonly sealed: string, readonly selected: boolean, readonly level: number) { super(); }
  eq(o: PrivateWidget) { return o.title === this.title && o.sealed === this.sealed && o.selected === this.selected && o.level === this.level; }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = "cm-private";
    el.classList.toggle("selected", this.selected);
    el.style.setProperty("--tg", String(this.level));
    mounted.set(el, mount(view, el, this.title, this.sealed));
    return el;
  }
  // selecting it, or writing into it, must not draw it afresh
  updateDOM(el: HTMLElement) {
    const m = mounted.get(el);
    if (!m || familyOf(this.sealed) !== familyOf(m.sealed())) return false;
    m.set(this.title, this.sealed);
    el.classList.toggle("selected", this.selected);
    el.style.setProperty("--tg", String(this.level));
    return true;
  }
  destroy(el: HTMLElement) { mounted.get(el)?.dispose(); mounted.delete(el); }
  ignoreEvent() { return true; }
}

interface Drawn { open: Set<number>; all: DecorationSet; atomic: DecorationSet }

function draw(state: EditorState, open: Set<number>): Drawn {
  const doc = state.doc;
  const all: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];
  const marks = new Map<number, [hide: number, level: number]>(); // content line → its `>` marks, and how far in it sits
  const indent = (cls: string, level: number) => Decoration.line({ class: cls, attributes: { style: `--tg:${level}` } });
  let hiddenTo = -1;
  const add = (r: Range<Decoration>) => { all.push(r); atomic.push(r); };
  for (const t of toggles(doc)) {
    if (t.start <= hiddenTo) continue; // inside a closed toggle
    const head = doc.line(t.start + 1);
    if (t.kind === "private") {
      marks.delete(head.number);
      marks.delete(head.number + 1);
      const to = doc.line(t.end + 1).to, sel = state.selection.main;
      add(Decoration.replace({ widget: new PrivateWidget(t.title, t.sealed!, !sel.empty && sel.from <= head.from && sel.to >= to, t.depth - 1), block: true }).range(head.from, to));
      continue;
    }
    const isOpen = open.has(head.from);
    marks.delete(head.number);
    all.push(indent("cm-toggle-h", t.depth - 1).range(head.from));
    add(Decoration.replace({ widget: new Chevron(isOpen, !t.title) }).range(head.from, head.from + t.titleAt));
    if (t.end === t.start) continue;
    if (!isOpen) {
      for (let n = t.start + 2; n <= t.end + 1; n++) marks.delete(n);
      add(Decoration.replace({ block: true }).range(doc.line(t.start + 2).from, doc.line(t.end + 1).to));
      hiddenTo = t.end;
      continue;
    }
    for (let n = t.start + 2; n <= t.end + 1; n++) marks.set(n, [markLength(doc.line(n).text, t.depth), t.depth]);
  }
  for (const [n, [len, level]] of marks) {
    const line = doc.line(n);
    all.push(indent("cm-toggle-b", level).range(line.from));
    if (len) add(Decoration.replace({}).range(line.from, line.from + len));
  }
  return { open, all: Decoration.set(all, true), atomic: Decoration.set(atomic, true) };
}

const field = StateField.define<Drawn>({
  create: (state) => draw(state, new Set()),
  update(value, tr) {
    const flips = tr.effects.filter((e) => e.is(flipToggle));
    let open = tr.docChanged ? new Set([...value.open].map((p) => tr.changes.mapPos(p, 1))) : value.open;
    let changed = tr.docChanged || flips.length > 0;
    for (const e of flips) {
      const { at, open: want } = (e as StateEffect<{ at: number; open?: boolean }>).value;
      open = new Set(open);
      if (want ?? !open.has(at)) open.add(at); else open.delete(at);
    }
    // a jump into a closed toggle (a link to a line in it, for one) opens it
    if (tr.selection) {
      const head = tr.state.doc.lineAt(tr.state.selection.main.head).number - 1;
      for (const t of toggles(tr.state.doc)) {
        const at = tr.state.doc.line(t.start + 1).from;
        if (t.kind === "toggle" && head > t.start && head <= t.end && !open.has(at)) { open = new Set(open).add(at); changed = true; }
        if (t.kind === "private") changed = true; // whether it's selected shows
      }
    }
    return changed ? draw(tr.state, open) : value;
  },
  provide: (f) => [
    EditorView.decorations.from(f, (v) => v.all),
    EditorView.atomicRanges.of((view) => view.state.field(f).atomic),
  ],
});

// ---------- keeping a sealed block in one piece ----------

const privateRanges = (doc: Text) => (doc.toString().includes(SEALED)
  ? toggles(doc).filter((t) => t.kind === "private").map((t) => ({ from: doc.line(t.start + 1).from, to: doc.line(t.end + 1).to, depth: t.depth }))
  : []);

const marksFor = (depth: number) => "> ".repeat(depth);
const PRIVATE_HEAD = /^[\s>]*\[!private\]/;
/** What goes between a sealed block and text typed after it: a blank line, or the marks of the toggle it is in. */
const gapAfter = (depth: number) => (depth > 1 ? `\n${marksFor(depth - 1)}` : "\n\n");

/** Typing, pasting and deleting can't change part of a sealed block, or join text onto it. */
const guardSealed = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move"))) return tr;
  const blocks = privateRanges(tr.startState.doc);
  if (!blocks.length) return tr;
  const doc = tr.startState.doc;
  let count = 0;
  tr.changes.iterChanges(() => count++);
  let blocked = false, changed = false, skipped = false;
  const changes: { from: number; to: number; insert: string }[] = [];
  let end = 0; // where the cursor goes if the text had to be moved off the block
  tr.changes.iterChanges((from, to, newFrom, _b, ins) => {
    let insert = ins.toString();
    let skip = false, at = -1;
    for (const b of blocks) {
      const whole = from <= b.from && to >= b.to;
      // formatting several lines at once leaves the sealed ones alone. Text added in two places
      // (code fences, a footnote) goes in whole or not at all, unless it has a line of its own.
      const ownLine = from === to && ((from === b.to && insert.startsWith("\n")) || (to === b.from && insert.endsWith("\n")));
      if (count > 1 && !whole && !ownLine && from <= b.to && to >= b.from) {
        if (from === to && insert.trim()) blocked = true;
        skip = skipped = changed = true;
        continue;
      }
      if (from < b.to && to > b.from && !whole) blocked = true;
      // text that would end up on the block's first or last line gets a line of its own
      if (from === b.to && insert && !insert.startsWith("\n")) { insert = gapAfter(b.depth) + insert; changed = true; at = insert.length; }
      if (to === b.from && insert && !insert.endsWith("\n")) {
        // inside a toggle, that line needs the toggle's marks or it would end the toggle
        if (b.depth > 1 && !insert.startsWith(">") && from === doc.lineAt(from).from) insert = marksFor(b.depth - 1) + insert;
        insert = `${insert}\n`; changed = true; at = insert.length - 1;
      }
      // and what is left when the block itself is cut, deleted or typed over stays in the toggle
      if (b.depth > 1 && from === b.from && to >= b.to && !insert.startsWith(">") && !doc.sliceString(to, doc.lineAt(to).to).startsWith(">")) {
        insert = marksFor(b.depth - 1) + insert; changed = true; at = insert.length;
      }
      // deleting the line break beside it would pull the neighbouring line onto it
      if (!insert && from === b.to && to > from && doc.sliceString(from, from + 1) === "\n" && to < doc.length && doc.sliceString(to, to + 1) !== "\n") blocked = true;
      if (!insert && to === b.from && from < to && from > 0 && doc.sliceString(to - 1, to) === "\n" && doc.sliceString(from - 1, from) !== "\n") blocked = true;
    }
    if (skip) return;
    if (at >= 0) end = newFrom + at;
    changes.push({ from, to, insert });
  });
  // a move is a delete and an insert: doing only one of them would lose or double the text
  if (blocked || (skipped && tr.isUserEvent("move"))) return [];
  if (!changed) return tr;
  return [{ changes, ...(count === 1 ? { selection: { anchor: end } } : {}), userEvent: "input", scrollIntoView: true } as TransactionSpec];
});

/** The cursor never sits in front of a toggle's hidden marks, where typing would break them. */
const pastMarks = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || !tr.newSelection.main.empty) return tr;
  const head = tr.newSelection.main.head;
  const line = tr.newDoc.lineAt(head);
  if (head !== line.from) return tr;
  let end = 0;
  tr.state.field(field).atomic.between(head, head, (from, to, d) => { if (from === head && to > from && !d.spec.block) end = to; });
  if (!end) return tr;
  // arrowing left from the start of the text goes up a line instead
  const leaving = !tr.docChanged && tr.startState.selection.main.head === end && line.number > 1;
  return [tr, { selection: { anchor: leaving ? line.from - 1 : end }, sequential: true }];
});

/** Backspace or Delete next to a sealed block selects it first, so one stray key can't remove it. */
const selectFirst = (forward: boolean) => (view: EditorView) => {
  const s = view.state.selection.main;
  if (!s.empty) return false;
  const doc = view.state.doc;
  const b = privateRanges(doc).find((b) => (forward ? s.head === b.from || s.head + 1 === b.from : s.head === b.to || s.head - 1 === b.to));
  if (!b) return false;
  // an empty line beside it is still just deleted
  const line = doc.lineAt(s.head);
  if (!line.length) { view.dispatch({ changes: forward ? { from: line.from, to: line.to + 1 } : { from: line.from - 1, to: line.to }, userEvent: "private" }); return true; }
  view.dispatch({ selection: EditorSelection.range(b.from, b.to) });
  return true;
};

// ---------- keys ----------

function enterBeside(view: EditorView) {
  const s = view.state.selection.main;
  if (!s.empty) return false;
  const b = privateRanges(view.state.doc).find((b) => s.head === b.from || s.head === b.to);
  if (!b) return false;
  const below = s.head === b.to;
  const insert = below ? gapAfter(b.depth) : `${marksFor(b.depth - 1)}\n`;
  view.dispatch({ changes: { from: s.head, insert }, selection: { anchor: s.head + insert.length - (below ? 0 : 1) }, userEvent: "private", scrollIntoView: true });
  return true;
}

/** Beside a sealed block that starts or ends the page there is no line for the keyboard to type
 *  into, so a typed character is put there by hand (the filter above gives it its own line). */
const typeBeside = Prec.highest(EditorView.domEventHandlers({
  keydown(e, view) {
    const s = view.state.selection.main;
    if (!s.empty || e.key.length !== 1 || e.metaKey || e.ctrlKey || e.isComposing) return false;
    if (e.target !== view.contentDOM || !privateRanges(view.state.doc).some((b) => s.head === b.from || s.head === b.to)) return false;
    e.preventDefault();
    view.dispatch({ changes: { from: s.head, insert: e.key }, selection: { anchor: s.head + 1 }, userEvent: "input.type", scrollIntoView: true });
    return true;
  },
}));

/** The closed toggle with hidden lines whose title is line `n` (from 0), if any. */
function closedAt(view: EditorView, n: number) {
  const t = toggles(view.state.doc).find((t) => t.kind === "toggle" && t.start === n && t.end > n);
  return t && !view.state.field(field).open.has(view.state.doc.line(n + 1).from) ? t : undefined;
}

/** Forward delete at the end of a closed title, or Backspace at the start of the line after its
 *  hidden lines, would merge text with lines that can't be seen: open it first. */
const openFirst = (forward: boolean) => (view: EditorView) => {
  const s = view.state.selection.main;
  if (!s.empty) return false;
  const doc = view.state.doc;
  const line = doc.lineAt(s.head);
  let head: number | undefined;
  if (forward) { if (s.head === line.to && closedAt(view, line.number - 1)) head = line.from; }
  else if (s.head === line.from && line.length) {
    const t = toggles(doc).find((t) => t.kind === "toggle" && t.end === line.number - 2 && closedAt(view, t.start));
    if (t) head = doc.line(t.start + 1).from;
  }
  if (head === undefined) return false;
  view.dispatch({ effects: flipToggle.of({ at: head, open: true }) });
  return true;
};

/** Enter on a title opens the toggle and starts a line inside it. At the very start of the title it
 *  makes room above instead. */
function enterTitle(view: EditorView) {
  const s = view.state.selection.main;
  const line = view.state.doc.lineAt(s.head);
  const h = HEADER.exec(line.text);
  if (!s.empty || !h || h[2].toLowerCase() !== "toggle") return false;
  if (h[3] && s.head === line.to - h[3].length) {
    // inside another toggle the new line keeps that one's marks, so it isn't split in two
    const insert = `${h[1].slice(0, h[1].lastIndexOf(">"))}\n`;
    view.dispatch({ changes: { from: line.from, insert }, selection: { anchor: s.head + insert.length }, userEvent: "private", scrollIntoView: true });
    return true;
  }
  const mark = `${h[1]} `;
  // an empty line is already waiting inside: go to it instead of adding another
  const next = line.number < view.state.doc.lines ? view.state.doc.line(line.number + 1) : null;
  const waiting = !!next && next.text.trimEnd() === h[1];
  view.dispatch({
    changes: waiting ? [] : { from: line.to, insert: `\n${mark}` },
    selection: { anchor: waiting ? next!.to : line.to + 1 + mark.length },
    effects: flipToggle.of({ at: line.from, open: true }),
    userEvent: "input", scrollIntoView: true,
  });
  return true;
}

function flipHere(view: EditorView) {
  const n = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
  const t = toggles(view.state.doc).filter((t) => t.kind === "toggle" && n >= t.start && n <= t.end).pop();
  if (!t) return false;
  const at = view.state.doc.line(t.start + 1).from;
  view.dispatch({ effects: flipToggle.of({ at }), selection: { anchor: view.state.doc.line(t.start + 1).to } });
  return true;
}

// ---------- making one ----------

/** Which document this editor state is: it stays through edits, and changes when another page is shown. */
const lineage = StateField.define<object>({ create: () => ({}), update: (v) => v });

/** The innermost plain toggle that line `n` (from 0) is the title or content of. */
const around = (doc: Text, n: number) => toggles(doc).filter((t) => t.kind === "toggle" && n >= t.start && n <= t.end).pop();

/** Put `block` on lines of its own in place of [from, to], with a blank line on either side. */
function place(view: EditorView, from: number, to: number, block: string) {
  const doc = view.state.doc;
  const before = from > 0 && doc.lineAt(from - 1).text.trim() ? "\n" : "";
  const after = to < doc.length && doc.lineAt(to + 1).text.trim() ? "\n" : "";
  return { from, to, insert: before + block + after, at: from + before.length };
}

/** Turn the cursor's line (or the selected lines) into a toggle: the first is its title.
 *  Inside a toggle, the new one goes one level deeper. */
export function insertToggle(view: EditorView) {
  const s = view.state.selection.main;
  const doc = view.state.doc;
  let a = doc.lineAt(s.from);
  const b = doc.lineAt(s.to);
  if (privateRanges(doc).some((r) => s.from <= r.to && s.to >= r.from)) return true;
  const parent = around(doc, a.number - 1);
  const onTitle = parent && parent.start === a.number - 1;
  const mark = parent ? marksFor(parent.depth + 1) : "";
  const text = onTitle ? [""] : view.state.sliceDoc(a.from, b.to).split("\n").map((l) => (parent ? l.slice(markLength(l, parent.depth)) : l));
  const [first, ...rest] = text;
  const title = first.replace(/^\s*(?:[-*+] (?:\[[ xX]\] )?|\d+[.)] |#{1,6} |> )/, "");
  const head = `${mark || "> "}[!toggle]- ${title}`;
  const block = [head, ...(rest.length ? rest : [""]).map((l) => (mark || "> ") + l)].join("\n");
  // blank lines would end the toggle it is inside
  const c = onTitle ? { from: a.to, to: a.to, insert: `\n${block}`, at: a.to + 1 }
    : parent ? { from: a.from, to: b.to, insert: block, at: a.from }
    : place(view, a.from, b.to, block);
  view.dispatch({
    changes: { from: c.from, to: c.to, insert: c.insert },
    // an empty title is typed first; otherwise carry on inside
    selection: { anchor: title ? c.at + block.length : c.at + head.length },
    effects: [...(onTitle ? [flipToggle.of({ at: a.from, open: true })] : []), flipToggle.of({ at: c.at, open: true })],
    userEvent: "private", scrollIntoView: true,
  });
  view.focus();
  return true;
}

/** An empty private toggle below the cursor's line, opened ready to type into. */
export function insertPrivate(view: EditorView) {
  if (view.state.facet(inPrivate)) { toast("A private toggle can't go inside another one."); return true; }
  const asked = view.state.selection.main.to;
  const page = view.state.field(lineage);
  void (async () => {
    if (!(await ensureUnlocked())) return;
    held = true;
    let sealed: string;
    dropCursor(); // what's typed while it is being made must not land on the page
    try { sealed = await api.privateSeal(""); } catch (e) { release(); view.focus(); return fail(e); }
    if (!view.dom.isConnected || view.state.field(lineage) !== page) return release();
    const doc = view.state.doc;
    let line = doc.lineAt(Math.min(asked, doc.length));
    // never in the middle of another private toggle
    const inside = privateRanges(doc).find((r) => line.from >= r.from && line.to <= r.to);
    if (inside) line = doc.lineAt(inside.to);
    // inside a code block it would only read as code: go below the block
    const code = fences(linesOf(doc)).get(line.number - 1);
    if (code !== undefined && code >= 0) line = doc.line(code + 1);
    const parent = around(doc, line.number - 1);
    const mark = parent ? marksFor(parent.depth + 1) : "> ";
    const block = `${mark}[!private]- \n${mark}${sealed}`;
    const empty = !line.text.slice(parent ? markLength(line.text, parent.depth) : 0).trim();
    const title_line = parent && parent.start === line.number - 1;
    let from: number, insert: string;
    if (parent) {
      // on an empty line inside it, use that line; otherwise go below this one
      from = empty && !title_line ? line.from : line.to;
      insert = (from === line.to ? "\n" : "") + block;
    } else {
      // on an empty line, use it; otherwise go below this one. A blank line keeps it apart.
      from = empty ? line.from : line.to;
      const lead = !empty ? "\n\n" : line.number > 1 && doc.line(line.number - 1).text.trim() ? "\n" : "";
      const trail = line.number === doc.lines || doc.line(line.number + 1).text.trim() ? "\n" : "";
      insert = lead + block + trail;
    }
    fresh = sealed;
    view.dispatch({
      changes: { from, to: line.to, insert }, selection: { anchor: from + insert.length },
      effects: title_line ? flipToggle.of({ at: line.from, open: true }) : [],
      userEvent: "private", scrollIntoView: true,
    });
  })();
  return true;
}

// where text being dropped will land: the filter below only knows the selection it was dragged from
let dropAt: number | null = null;
const dropSpot = EditorView.domEventHandlers({
  drop(e, view) { dropAt = view.posAtCoords({ x: e.clientX, y: e.clientY }, false); return false; },
});

/** Several lines pasted into a toggle all go into it, and a pasted private toggle gets whole lines
 *  of its own, so nothing is joined onto its ciphertext. */
const pasteInside = EditorView.clipboardInputFilter.of((text, state) => {
  const at = dropAt;
  dropAt = null;
  if (!text.includes("\n")) return text;
  const { from, to } = at === null ? state.selection.main : { from: at, to: at };
  const line = state.doc.lineAt(from), last = state.doc.lineAt(to);
  const beforeMarks = (l: Line, pos: number, depth: number) => pos - l.from < markLength(l.text, depth);
  let t = around(state.doc, line.number - 1);
  // pasting over a toggle from the start of its title replaces it: what counts is the one around it
  if (t && from !== to && t.start === line.number - 1 && beforeMarks(line, from, t.depth))
    t = toggles(state.doc).filter((o) => o.kind === "toggle" && o.start < line.number - 1 && o.end >= line.number - 1).pop();
  const mark = t ? marksFor(t.depth) : "";
  const lines = text.split("\n");
  // in front of the marks the first line needs them too: at a private toggle's start edge, or
  // when a private toggle is pasted, whose two lines must end up at the same depth
  const bare = !!t && beforeMarks(line, from, t.depth) && (text.includes(SEALED) || (from === to && PRIVATE_HEAD.test(line.text)));
  // whatever was pasted keeps its own shape, one level further in
  let out = !t ? text : lines.map((l, i) => (i || bare ? mark + l : l)).join("\n");
  if (text.includes(SEALED)) {
    const before = line.text.slice(t ? markLength(line.text, t.depth) : 0, from - line.from);
    if (before.trim()) out = (t ? `\n${mark}` : "\n\n") + out;
    // what is left of the last line moves below, with its own marks or new ones
    if (last.text.slice(to - last.from).trim()) out = t && beforeMarks(last, to, t.depth) ? `${out}\n${mark.trimEnd()}\n` : `${out}\n${mark}`;
  }
  return out;
});

/** Text copied from inside a toggle leaves that toggle's marks behind. */
const copyOut = EditorView.clipboardOutputFilter.of((text, state) => {
  const s = state.selection.main;
  if (s.empty || !text.includes("\n")) return text;
  const a = state.doc.lineAt(s.from).number - 1, b = state.doc.lineAt(s.to).number - 1;
  const t = around(state.doc, a);
  if (!t || a === t.start || b > t.end) return text;
  // Taken from the very start of a line, the marks were selected too: everything is copied as it
  // is. A private toggle is the exception, and loses them on both its lines.
  const fromStart = s.from === state.doc.lineAt(s.from).from;
  if (fromStart && !PRIVATE_HEAD.test(text)) return text;
  return text.split("\n").map((l, i) => (i || fromStart ? l.slice(markLength(l, t.depth)) : l)).join("\n");
});

export const toggleLists = [
  keepOffPage,
  field,
  copyOut,
  dropSpot,
  pasteInside,
  lineage,
  guardSealed,
  pastMarks,
  typeBeside,
  Prec.highest(keymap.of([
    // an open suggestion list takes Enter first
    { key: "Enter", run: (v) => completionStatus(v.state) !== "active" && (enterBeside(v) || enterTitle(v)) },
    { key: "Mod-Enter", run: flipHere },
    { key: "Backspace", run: (v) => selectFirst(false)(v) || openFirst(false)(v) },
    { key: "Delete", run: (v) => selectFirst(true)(v) || openFirst(true)(v) },
    { key: "Ctrl-d", run: (v) => selectFirst(true)(v) || openFirst(true)(v) },
  ])),
  keymap.of([
    { key: "Mod-Alt-7", run: insertToggle },
    { key: "Mod-Alt-8", run: insertPrivate },
  ]),
];
