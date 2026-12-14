// Markdown editor: CodeMirror 6 with styled headings, [[wikilinks]] (⌘-click to
// follow, autocomplete after `[[`) and clickable task checkboxes.
import { createEffect, on, onCleanup, onMount } from "solid-js";
import { EditorState, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration, type DecorationSet, EditorView, keymap, MatchDecorator, placeholder, ViewPlugin, type ViewUpdate, WidgetType,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { tags as t } from "@lezer/highlight";
import { api } from "../lib/api";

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

// ---------- [[ autocomplete ----------
async function linkCompletions(ctx: CompletionContext): Promise<CompletionResult | null> {
  const m = ctx.matchBefore(/\[\[[^\[\]\n|]*$/);
  if (!m) return null;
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
  ref?: (api: { insert: (text: string) => void; focus: () => void }) => void;
}

export default function Editor(p: EditorProps) {
  let host!: HTMLDivElement;
  let view: EditorView | undefined;

  const extensions = () => [
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    markdown({ base: markdownLanguage }),
    syntaxHighlighting(highlight),
    EditorView.lineWrapping,
    placeholder(p.placeholder ?? "Start writing…"),
    wikilinks,
    tasks,
    autocompletion({ override: [linkCompletions], icons: false }),
    EditorView.updateListener.of((u) => u.docChanged && p.onChange(u.state.doc.toString())),
    EditorView.domEventHandlers({
      mousedown(e, v) {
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
      },
    }),
  ];
  const makeState = (doc: string) => EditorState.create({ doc, extensions: extensions() });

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
    });
  });
  createEffect(on(() => p.docKey, () => view?.setState(makeState(p.value)), { defer: true }));
  onCleanup(() => view?.destroy());

  return <div ref={host} />;
}
