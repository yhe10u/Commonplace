// Markdown editor: CodeMirror 6 with styled headings, [[wikilinks]] (⌘-click to
// follow, autocomplete after `[[`, a command menu after `/`) and clickable task checkboxes.
import { createEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { EditorState, RangeSetBuilder, StateEffect, StateField, type Range } from "@codemirror/state";
import {
  Decoration, type DecorationSet, EditorView, keymap, MatchDecorator, placeholder, ViewPlugin, type ViewUpdate, WidgetType,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from "@codemirror/commands";
import { HighlightStyle, indentUnit, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { tags as t } from "@lezer/highlight";
import { api } from "../lib/api";
import { BULLET_STYLES, bulletStyle, glyphFor, setBulletStyle } from "../lib/bullets";
import { toast } from "../lib/store";
import { openMenu } from "./ui";
import { innerEditor, inPrivate, insertPrivate, insertToggle, toggleLists } from "./toggleBlocks";
import { elsewhere, slashCommands, slashIcon, slashKeys } from "./slash";
import { sfx } from "../lib/sound";
import { showToolbar } from "../lib/store";
import {
  activeMarks, blockAt, type Block, clearFormatting, doRedo, doUndo, indent, insertCodeBlock, insertFootnote, insertLink, insertRule,
  insertTable, insertWikilink, type Mark, keptAt, outdent, setBlock, shiftInToggle, toggleMark,
} from "../lib/format";
import {
  Bold, Brackets, ChevronDown, Code, Highlighter, IndentDecrease, IndentIncrease, Italic, List, ListOrdered, ListTodo,
  Redo2, RemoveFormatting, Strikethrough, Superscript, TextQuote, Undo2,
} from "lucide-solid";

const highlight = HighlightStyle.define([
  { tag: t.heading1, class: "cm-h1" },
  { tag: t.heading2, class: "cm-h2" },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], class: "cm-h3" },
  { tag: t.processingInstruction, class: "cm-mark" },
  { tag: t.strong, class: "cm-strong" },
  { tag: t.emphasis, class: "cm-em" },
  { tag: t.strikethrough, class: "cm-strike" },
  { tag: t.monospace, class: "cm-code" },
  { tag: t.quote, class: "cm-quote" },
  { tag: [t.url, t.link], class: "cm-url" },
]);

// ---------- wikilinks ----------
const linkTarget = (inner: string) => inner.split("|")[0].split("#")[0].trim();
const wikiMatcher = new MatchDecorator({
  regexp: /\[\[([^\[\]\n]+)\]\]/g,
  decoration: (m) => Decoration.mark({ class: "cm-wikilink", attributes: { "data-target": linkTarget(m[1]), title: "⌘-click to open" } }),
});
const wikilinks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = wikiMatcher.createDeco(view); }
    update(u: ViewUpdate) { this.decorations = wikiMatcher.updateDeco(u, this.decorations); }
  },
  { decorations: (v) => v.decorations },
);

// ---------- ==highlight== ----------
const hlMatcher = new MatchDecorator({ regexp: /==([^=\n]+)==/g, decoration: () => Decoration.mark({ class: "cm-hl" }) });
const highlights = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = hlMatcher.createDeco(view); }
    update(u: ViewUpdate) { this.decorations = hlMatcher.updateDeco(u, this.decorations); }
  },
  { decorations: (v) => v.decorations },
);

/** Google Docs-style shortcuts for the formatting bar's commands. */
const formatKeys = keymap.of([
  { key: "Mod-b", run: (v) => toggleMark(v, "**") },
  { key: "Mod-i", run: (v) => toggleMark(v, "*") },
  { key: "Mod-Shift-x", run: (v) => toggleMark(v, "~~") },
  { key: "Mod-Shift-h", run: (v) => toggleMark(v, "==") },
  { key: "Mod-e", run: (v) => toggleMark(v, "`") },
  { key: "Mod-Alt-0", run: (v) => setBlock(v, "p") },
  { key: "Mod-Alt-1", run: (v) => setBlock(v, "h1") },
  { key: "Mod-Alt-2", run: (v) => setBlock(v, "h2") },
  { key: "Mod-Alt-3", run: (v) => setBlock(v, "h3") },
  { key: "Mod-Shift-7", run: (v) => setBlock(v, "number") },
  { key: "Mod-Shift-8", run: (v) => setBlock(v, "bullet") },
  { key: "Mod-Shift-9", run: (v) => setBlock(v, "task") },
  { key: "Mod-Alt-f", run: insertFootnote },
]);

const BLOCKS: { id: Block; label: string; keys: string }[] = [
  { id: "p", label: "Normal text", keys: "⌘⌥0" },
  { id: "h1", label: "Heading 1", keys: "⌘⌥1" },
  { id: "h2", label: "Heading 2", keys: "⌘⌥2" },
  { id: "h3", label: "Heading 3", keys: "⌘⌥3" },
  { id: "quote", label: "Quote", keys: "" },
];

/** The formatting bar above the text: undo, text style, inline marks, lists,
 *  indent, links and inserts. Buttons don't take focus from the text. */
function Toolbar(p: { view: () => EditorView | undefined; block: Block; marks: Set<Mark> }) {
  const run = (f: (v: EditorView) => unknown) => (e: MouseEvent) => { e.preventDefault(); const v = p.view(); if (v) f(v); };
  const keep = (e: MouseEvent) => e.preventDefault(); // keep the text's selection
  const B = (bp: { title: string; on?: boolean; act: (v: EditorView) => unknown; children: any }) => (
    <button class={`tb-b ${bp.on ? "on" : ""}`} title={bp.title} onMouseDown={keep} onClick={run(bp.act)}>{bp.children}</button>
  );
  const styleMenu = (e: MouseEvent) => openMenu(e, BLOCKS.map((b) => ({
    label: `${b.label}${b.keys ? `   ${b.keys}` : ""}`, icon: p.block === b.id ? "✓" : " ", action: () => { const v = p.view(); if (v) setBlock(v, b.id); },
  })));
  const bulletMenu = (e: MouseEvent) => openMenu(e, BULLET_STYLES.map((s) => ({
    label: `${s.glyphs[0]}  ${s.label}`, icon: bulletStyle() === s.id ? "✓" : " ", action: () => setBulletStyle(s.id),
  })));
  const insertMenu = (e: MouseEvent) => openMenu(e, [
    { label: "Link to a page   [[", icon: "⟦", action: () => { const v = p.view(); if (v) insertWikilink(v); } },
    { label: "Web link", icon: "↗", action: () => { const v = p.view(); if (v) insertLink(v); } },
    { label: "Footnote   ⌥⌘F", icon: "¹", action: () => { const v = p.view(); if (v) insertFootnote(v); } },
    { label: "Table", icon: "▦", action: () => { const v = p.view(); if (v) insertTable(v); } },
    { label: "Code block", icon: "{}", action: () => { const v = p.view(); if (v) insertCodeBlock(v); } },
    { label: "Divider", icon: "—", action: () => { const v = p.view(); if (v) insertRule(v); } },
    { label: "Toggle list   ⌥⌘7", icon: "▸", action: () => { const v = p.view(); if (v) insertToggle(v); } },
    { label: "Private toggle list   ⌥⌘8", icon: "🔒", action: () => { const v = p.view(); if (v) insertPrivate(v); } },
  ]);
  const S = 15;
  return (
    <div class="tb" onMouseDown={keep}>
      <B title="Undo (⌘Z)" act={doUndo}><Undo2 size={S} /></B>
      <B title="Redo (⇧⌘Z)" act={doRedo}><Redo2 size={S} /></B>
      <i class="tb-sep" />
      <button class="tb-style" title="Text style" onMouseDown={keep} onClick={styleMenu}>
        {BLOCKS.find((b) => b.id === p.block)?.label ?? "Normal text"}<ChevronDown size={13} />
      </button>
      <i class="tb-sep" />
      <B title="Bold (⌘B)" on={p.marks.has("**")} act={(v) => toggleMark(v, "**")}><Bold size={S} /></B>
      <B title="Italic (⌘I)" on={p.marks.has("*")} act={(v) => toggleMark(v, "*")}><Italic size={S} /></B>
      <B title="Strikethrough (⇧⌘X)" on={p.marks.has("~~")} act={(v) => toggleMark(v, "~~")}><Strikethrough size={S} /></B>
      <B title="Highlight (⇧⌘H)" on={p.marks.has("==")} act={(v) => toggleMark(v, "==")}><Highlighter size={S} /></B>
      <B title="Inline code (⌘E)" on={p.marks.has("`")} act={(v) => toggleMark(v, "`")}><Code size={S} /></B>
      <i class="tb-sep" />
      <B title="Bulleted list (⇧⌘8)" on={p.block === "bullet"} act={(v) => setBlock(v, "bullet")}><List size={S} /></B>
      <button class="tb-style tb-bs" title="Bullet style" onMouseDown={keep} onClick={bulletMenu}><ChevronDown size={12} /></button>
      <B title="Numbered list (⇧⌘7)" on={p.block === "number"} act={(v) => setBlock(v, "number")}><ListOrdered size={S} /></B>
      <B title="Checklist (⇧⌘9)" on={p.block === "task"} act={(v) => setBlock(v, "task")}><ListTodo size={S} /></B>
      <B title="Quote" on={p.block === "quote"} act={(v) => setBlock(v, "quote")}><TextQuote size={S} /></B>
      <B title="Decrease indent (⇧Tab)" act={outdent}><IndentDecrease size={S} /></B>
      <B title="Increase indent (Tab)" act={indent}><IndentIncrease size={S} /></B>
      <i class="tb-sep" />
      <B title="Link to a page ([[)" act={insertWikilink}><Brackets size={S} /></B>
      <B title="Footnote (⌥⌘F)" act={insertFootnote}><Superscript size={S} /></B>
      <button class="tb-style tb-ins" title="Insert" onMouseDown={keep} onClick={insertMenu}>Insert<ChevronDown size={13} /></button>
      <i class="tb-sep" />
      <B title="Clear formatting" act={clearFormatting}><RemoveFormatting size={S} /></B>
    </div>
  );
}

// ---------- bullet styles ----------
// A list marker (-, * or +) is drawn as the chosen glyph, by nesting level. The text stays `-`.
const refreshBullets = StateEffect.define<null>();
class BulletWidget extends WidgetType {
  constructor(readonly glyph: string) { super(); }
  eq(o: BulletWidget) { return o.glyph === this.glyph; }
  toDOM() { const el = document.createElement("span"); el.className = "cm-bullet"; el.textContent = this.glyph; return el; }
}
function bulletDecos(view: EditorView) {
  const b = new RangeSetBuilder<Decoration>();
  if (bulletStyle() === "raw") return b.finish();
  const doc = view.state.doc;
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from, to,
      enter(n) {
        if (n.name !== "ListMark") return;
        const mark = doc.sliceString(n.from, n.to);
        if (!/^[-*+]$/.test(mark)) return;
        if (/^ \[[ xX]\]/.test(doc.sliceString(n.to, n.to + 4))) return; // a checklist item keeps its checkbox
        const line = doc.lineAt(n.from);
        const lead = /^[\t ]*/.exec(line.text)![0];
        const tabs = (lead.match(/\t/g) ?? []).length, spaces = lead.length - tabs;
        const depth = tabs + (spaces >= 4 ? Math.floor(spaces / 4) : Math.floor(spaces / 2));
        b.add(n.from, n.to, Decoration.replace({ widget: new BulletWidget(glyphFor(depth)) }));
      },
    });
  }
  return b.finish();
}
const bullets = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = bulletDecos(view); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshBullets)))) this.decorations = bulletDecos(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

// ---------- task checkboxes ----------
class TaskWidget extends WidgetType {
  constructor(readonly done: boolean, readonly pos: number) { super(); }
  eq(o: TaskWidget) { return o.done === this.done && o.pos === this.pos; }
  toDOM() {
    const el = document.createElement("span");
    el.className = `cm-task ${this.done ? "done" : ""}`;
    el.textContent = "✓";
    el.dataset.pos = String(this.pos);
    return el;
  }
  ignoreEvent() { return false; }
}
const TASK = /^(\s*[-*+] )\[( |x|X)\]/;
function taskDecos(view: EditorView) {
  const b = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos);
      const m = TASK.exec(line.text);
      if (m) {
        const start = line.from + m[1].length;
        const done = m[2] !== " ";
        if (done) b.add(line.from, line.from, Decoration.line({ class: "cm-task-done-line" }));
        b.add(start, start + 3, Decoration.replace({ widget: new TaskWidget(done, start) }));
      }
      pos = line.to + 1;
    }
  }
  return b.finish();
}
const tasks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = taskDecos(view); }
    update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = taskDecos(u.view); }
  },
  { decorations: (v) => v.decorations },
);

// ---------- ![[embeds]] ----------
// A line that is only `![[Page]]` (or `![[Page#^block]]`, `![[Page#Heading]]`)
// shows that page's text in a card below it. Block widgets must come from a
// StateField, not a view plugin.
const embedCache = new Map<string, { at: number; p: Promise<{ title: string; text: string; found: boolean } | null> }>();
const loadEmbed = (target: string) => {
  const hit = embedCache.get(target);
  if (hit && Date.now() - hit.at < 8000) return hit.p;
  const p = api.pagePart(target).catch(() => null);
  embedCache.set(target, { at: Date.now(), p });
  return p;
};
let followEmbed: (t: string) => void = () => {};
class EmbedWidget extends WidgetType {
  constructor(readonly target: string) { super(); }
  eq(o: EmbedWidget) { return o.target === this.target; }
  toDOM() {
    const box = document.createElement("div");
    box.className = "cm-embed";
    const head = document.createElement("div");
    head.className = "cm-embed-h";
    head.textContent = `↳ ${this.target}`;
    head.onmousedown = (e) => { e.preventDefault(); followEmbed(this.target); };
    const body = document.createElement("div");
    body.className = "cm-embed-b";
    body.textContent = "…";
    box.append(head, body);
    loadEmbed(this.target).then((r) => {
      body.textContent = !r ? "This page doesn't exist yet." : !r.found ? "That paragraph or heading wasn't found." : r.text.replace(/\s\^[a-z0-9-]+$/gm, "") || "(empty)";
      body.classList.toggle("missing", !r || !r.found);
    });
    return box;
  }
  ignoreEvent() { return true; }
}
const EMBED_LINE = /^\s*!\[\[([^\[\]\n]+)\]\]\s*$/;
function embedDecos(state: EditorState) {
  const out: Range<Decoration>[] = [];
  for (let i = 1; i <= state.doc.lines; i++) {
    const line = state.doc.line(i);
    const m = EMBED_LINE.exec(line.text);
    if (m) out.push(Decoration.widget({ widget: new EmbedWidget(m[1].split("|")[0].trim()), block: true, side: 1 }).range(line.to));
  }
  return Decoration.set(out);
}
const embeds = StateField.define<DecorationSet>({
  create: embedDecos,
  update: (deco, tr) => (tr.docChanged ? embedDecos(tr.state) : deco),
  provide: (f) => EditorView.decorations.from(f),
});

// ---------- ^block-id markers ----------
const blockIdMatcher = new MatchDecorator({ regexp: /\s\^[a-z0-9-]{3,}$/gm, decoration: () => Decoration.mark({ class: "cm-blockid" }) });
const blockIds = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = blockIdMatcher.createDeco(view); }
    update(u: ViewUpdate) { this.decorations = blockIdMatcher.updateDeco(u, this.decorations); }
  },
  { decorations: (v) => v.decorations },
);

// ---------- [[ autocomplete ----------
async function linkCompletions(ctx: CompletionContext): Promise<CompletionResult | null> {
  const m = ctx.matchBefore(/\[\[[^\[\]\n|]*$/);
  if (!m || elsewhere(ctx)) return null;
  const query = m.text.slice(2);
  const targets = await api.linkTargets(query).catch(() => []);
  const after = ctx.state.sliceDoc(ctx.pos, ctx.pos + 2);
  const close = after === "]]" ? "" : "]]";
  return {
    from: m.from + 2,
    filter: false,
    options: targets.map((x) => ({
      label: x.key,
      displayLabel: x.label,
      detail: x.module === "habit" ? "habit" : x.module === "journal" ? "journal" : "note",
      apply: x.key + close,
    })),
  };
}

export interface EditorProps {
  value: string;
  /** Changing this replaces the document (and resets undo history). */
  docKey: string;
  onChange: (value: string) => void;
  onFollow: (target: string) => void;
  placeholder?: string;
  /** Show the formatting bar (if it's turned on in Settings). */
  toolbar?: boolean;
  /** This page's link name, for "Copy link to this paragraph". */
  pageTitle?: string;
  ref?: (api: { insert: (text: string) => void; focus: () => void; reveal: (anchor: string) => boolean }) => void;
}

/** Tab: on a list line, at the start of a line or over a selection it indents
 *  the line(s); in the middle of text it inserts a tab. Shift-Tab outdents. */
const tabKeys = keymap.of([
  {
    key: "Tab",
    run: (v) => {
      const sel = v.state.selection.main;
      const line = v.state.doc.lineAt(sel.head);
      const before = line.text.slice(0, sel.head - line.from);
      // a toggle's `>` marks don't count: a list or an empty line inside one still indents
      const kept = Math.max(0, keptAt(v.state, line.number));
      if (!sel.empty || /^\s*([-*+]|\d+[.)])\s/.test(line.text.slice(kept)) || !before.slice(kept).trim()) return shiftInToggle(v, false) || indentMore(v);
      v.dispatch(v.state.replaceSelection("\t"), { scrollIntoView: true, userEvent: "input" });
      return true;
    },
    shift: (v) => shiftInToggle(v, true) || indentLess(v),
  },
]);

export default function Editor(p: EditorProps) {
  let host!: HTMLDivElement;
  let view: EditorView | undefined;
  // the editor inside a private toggle that was last typed in: the formatting bar follows it
  let inner: EditorView | undefined;
  const target = () => (inner && view?.dom.contains(inner.dom) ? inner : view);
  // once a title or other field has the cursor, the bar belongs to the page again
  const leftInner = (e: FocusEvent) => {
    const el = e.target as HTMLElement;
    if (!inner || !view || inner.dom.contains(el) || !el.matches("input, textarea")) return;
    inner = undefined;
    track(view.state);
  };
  onMount(() => document.addEventListener("focusin", leftInner));
  onCleanup(() => document.removeEventListener("focusin", leftInner));
  const [block, setBlockState] = createSignal<Block>("p");
  const [marks, setMarks] = createSignal<Set<Mark>>(new Set());
  const track = (st: EditorState) => {
    setBlockState(blockAt(st));
    const m = activeMarks(st);
    const cur = marks();
    if (m.size !== cur.size || [...m].some((x) => !cur.has(x))) setMarks(m);
  };

  /** What writing in this app does, on a page or inside one of its private toggles. */
  const writing = () => [
    history(),
    tabKeys,
    formatKeys,
    keymap.of([...defaultKeymap, ...historyKeymap]),
    indentUnit.of("\t"),
    EditorState.tabSize.of(4),
    markdown({ base: markdownLanguage }),
    syntaxHighlighting(highlight),
    EditorView.lineWrapping,
    wikilinks,
    highlights,
    tasks,
    bullets,
    slashKeys,
    toggleLists,
    // no typing delay: both lists are local, and Enter right after the last letter must reach them
    autocompletion({ override: [linkCompletions, slashCommands], activateOnTypingDelay: 0, icons: false, addToOptions: [slashIcon] }),
  ];
  // the editor inside a private toggle: the same writing, with nothing that fetches or saves
  const inside = (onChange: (text: string) => void) => [
    writing(),
    placeholder("Type here. It’s encrypted as you go."),
    inPrivate.of(true),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange(u.state.doc.toString());
      if (u.view.hasFocus && (u.docChanged || u.selectionSet || u.focusChanged)) { inner = u.view; track(u.state); }
    }),
    EditorView.domEventHandlers({ mousedown: pageMouse }),
  ];
  const pageMouse = (e: MouseEvent, v: EditorView) => {
    const el = e.target as HTMLElement;
    const task = el.closest(".cm-task") as HTMLElement | null;
    if (task) {
      const pos = Number(task.dataset.pos);
      const cur = v.state.sliceDoc(pos + 1, pos + 2);
      v.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: cur === " " ? "x" : " " } });
      e.preventDefault();
      return true;
    }
    const link = el.closest(".cm-wikilink") as HTMLElement | null;
    if (link && (e.metaKey || e.ctrlKey)) {
      p.onFollow(link.dataset.target ?? "");
      e.preventDefault();
      return true;
    }
    return false;
  };
  const extensions = () => [
    writing(),
    placeholder(p.placeholder ?? "Start writing…"),
    embeds,
    blockIds,
    innerEditor.of(inside),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) p.onChange(u.state.doc.toString());
      if (u.view.hasFocus && (u.selectionSet || u.focusChanged)) inner = undefined;
      if (u.view === target() && (u.docChanged || u.selectionSet || u.focusChanged)) track(u.state);
    }),
    EditorView.domEventHandlers({
      contextmenu(e, v) {
        if (!p.pageTitle) return false;
        const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos == null) return false;
        const line = v.state.doc.lineAt(pos);
        const text = line.text.trim();
        const items = [{ label: "Copy link to this page", icon: "⧉", action: () => copy(`[[${p.pageTitle}]]`) }];
        if (text) {
          const heading = /^#{1,6}\s+(.+)$/.exec(text);
          items.unshift(heading
            ? { label: "Copy link to this heading", icon: "§", action: () => copy(`[[${p.pageTitle}#${heading[1].trim()}]]`) }
            : { label: "Copy link to this paragraph", icon: "¶", action: () => {
                // give the paragraph a stable id (a small ^marker at its end) the first time
                const existing = /\s\^([a-z0-9-]{3,})\s*$/.exec(line.text);
                let id = existing?.[1];
                if (!id) {
                  id = Math.random().toString(36).slice(2, 8);
                  v.dispatch({ changes: { from: line.to, insert: ` ^${id}` } });
                }
                copy(`[[${p.pageTitle}#^${id}]]`);
              } });
        }
        openMenu(e, items);
        return true;
      },
      mousedown: pageMouse,
    }),
  ];
  const makeState = (doc: string) => EditorState.create({ doc, extensions: extensions() });
  const copy = (t: string) => { navigator.clipboard.writeText(t); sfx("copy"); toast(`Copied ${t}. Paste it anywhere to link here.`); };
  followEmbed = (t) => p.onFollow(t);

  // changing the bullet style redraws the bullets in the open note
  createEffect(() => { bulletStyle(); view?.dispatch({ effects: refreshBullets.of(null) }); });

  onMount(() => {
    view = new EditorView({ state: makeState(p.value), parent: host });
    p.ref?.({
      insert: (text) => {
        if (!view) return;
        const end = view.state.doc.length;
        const sep = view.state.doc.toString().endsWith("\n") || end === 0 ? "" : "\n";
        view.dispatch({ changes: { from: end, insert: sep + text }, selection: { anchor: end + sep.length + text.length } });
        view.focus();
      },
      focus: () => view?.focus(),
      /** Scroll to a `^block-id` or heading and select it. */
      reveal: (anchor: string) => {
        if (!view) return false;
        const doc = view.state.doc;
        const want = anchor.startsWith("^") ? anchor : anchor.toLowerCase();
        for (let i = 1; i <= doc.lines; i++) {
          const l = doc.line(i);
          const hit = anchor.startsWith("^") ? l.text.trimEnd().endsWith(want) : /^#{1,6}\s/.test(l.text) && l.text.replace(/^#+\s*/, "").trim().toLowerCase() === want;
          if (hit) {
            view.dispatch({ selection: { anchor: l.from, head: l.to }, effects: EditorView.scrollIntoView(l.from, { y: "center" }) });
            view.focus();
            return true;
          }
        }
        return false;
      },
    });
  });
  createEffect(on(() => p.docKey, () => view?.setState(makeState(p.value)), { defer: true }));
  onCleanup(() => view?.destroy());

  return (
    <>
      <Show when={p.toolbar && showToolbar()}><Toolbar view={target} block={block()} marks={marks()} /></Show>
      <div ref={host} />
    </>
  );
}
