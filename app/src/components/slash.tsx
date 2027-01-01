// The "/" menu: type / at the start of a line or after a space, keep typing to narrow it down,
// Enter to do it, Escape to keep the slash as ordinary text.
import { closeCompletion, completionStatus, pickedCompletion, selectedCompletionIndex, type Completion, type CompletionContext, type CompletionResult, type CompletionSection } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { type EditorState, MapMode, Prec, StateEffect, StateField } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import { render } from "solid-js/web";
import {
  Brackets, Calendar, ChevronRight, Clock, Code, Heading1, Heading2, Heading3, Link, List, ListOrdered, ListTodo, Lock, Minus, Superscript,
  Table, TextQuote, Type,
} from "lucide-solid";
import { asOne, blockAt, type Block, insertCodeBlock, insertFootnote, insertLink, insertRule, insertTable, insertWikilink, keptAt, setBlock } from "../lib/format";
import { inPrivate, insertPrivate, insertToggle } from "./toggleBlocks";

type IconC = typeof Type;

interface Command {
  name: string;
  /** Other words it is found by. */
  words: string[];
  icon: IconC;
  /** Shown on the right: what to type or press for the same thing. */
  hint?: string;
  /** Works inside a line of text, so it is also offered on a toggle's title. */
  inline?: boolean;
  run: (view: EditorView) => unknown;
}

const blocks: CompletionSection = { name: "Blocks", rank: 0 };
const inserts: CompletionSection = { name: "Insert", rank: 1 };

const to = (kind: Block) => (view: EditorView) => { if (blockAt(view.state) !== kind) setBlock(view, kind); };
const type = (view: EditorView, text: string) => {
  const at = view.state.selection.main.head;
  view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input", scrollIntoView: true });
};
const day = () => new Date().toLocaleDateString("en-CA");
const clock = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

const COMMANDS: (Command & { section: CompletionSection })[] = [
  { section: blocks, name: "Text", words: ["plain", "paragraph", "normal"], icon: Type, run: to("p") },
  { section: blocks, name: "Heading 1", words: ["h1", "title"], icon: Heading1, hint: "#", run: to("h1") },
  { section: blocks, name: "Heading 2", words: ["h2", "subtitle"], icon: Heading2, hint: "##", run: to("h2") },
  { section: blocks, name: "Heading 3", words: ["h3"], icon: Heading3, hint: "###", run: to("h3") },
  { section: blocks, name: "Bulleted list", words: ["ul", "unordered", "bullets"], icon: List, hint: "-", run: to("bullet") },
  { section: blocks, name: "Numbered list", words: ["ol", "ordered"], icon: ListOrdered, hint: "1.", run: to("number") },
  { section: blocks, name: "To-do list", words: ["todo", "task", "checklist", "checkbox"], icon: ListTodo, hint: "- [ ]", run: to("task") },
  { section: blocks, name: "Toggle list", words: ["collapse", "fold", "dropdown"], icon: ChevronRight, hint: "⌥⌘7", run: insertToggle },
  { section: blocks, name: "Private toggle list", words: ["secret", "password", "locked", "hidden", "encrypted"], icon: Lock, hint: "⌥⌘8", run: insertPrivate },
  { section: blocks, name: "Quote", words: ["blockquote"], icon: TextQuote, hint: ">", run: to("quote") },
  { section: blocks, name: "Divider", words: ["hr", "line", "separator", "rule"], icon: Minus, hint: "---", run: insertRule },
  { section: blocks, name: "Table", words: ["grid"], icon: Table, run: insertTable },
  { section: blocks, name: "Code block", words: ["snippet", "pre"], icon: Code, hint: "```", run: insertCodeBlock },
  { section: inserts, name: "Link to a page", words: ["page", "wikilink", "mention"], icon: Brackets, hint: "[[", inline: true, run: insertWikilink },
  { section: inserts, name: "Web link", words: ["url", "href"], icon: Link, inline: true, run: insertLink },
  { section: inserts, name: "Footnote", words: ["reference", "citation"], icon: Superscript, hint: "⌥⌘F", inline: true, run: insertFootnote },
  { section: inserts, name: "Today’s date", words: ["date", "today", "day", "journal"], icon: Calendar, inline: true, run: (v) => type(v, `[[${day()}]]`) },
  { section: inserts, name: "Time now", words: ["time", "now", "clock"], icon: Clock, inline: true, run: (v) => type(v, `${clock()} `) },
];

/** Lower is better; -1 doesn't match. */
function score(c: Command, q: string) {
  if (!q) return 0;
  const name = c.name.toLowerCase().replace("’", "'");
  if (name.startsWith(q)) return 0;
  if (name.split(/[\s-]+/).some((w) => w.startsWith(q)) || name.replace(/[\s-]+/g, "").startsWith(q)) return 1;
  return c.words.some((w) => w.startsWith(q)) ? 2 : -1;
}

function within(state: EditorState, pos: number, names: RegExp) {
  for (let n: { name: string; parent: any } | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent)
    if (names.test(n.name)) return true;
  return false;
}
/** In code, a link or an address a slash is just a slash. */
const literal = (state: EditorState, pos: number) => within(state, pos, /^(FencedCode|CodeBlock|InlineCode|CodeText|URL|Autolink|Link|Image)$/);
// (the line right under a table also parses as part of it, hence the pipe)
const inTable = (state: EditorState, pos: number) => state.doc.lineAt(pos).text.includes("|") && within(state, pos, /^Table$/);

// a slash after a space or at the start of a line, and what is typed directly after it
const QUERY = /(?:^|\s)\/(?:[^\s/][^/\n]{0,30})?$/;
/** Nothing but the marks that start a line: their space is part of them. */
const MARKERS = /^\s*(>\s*)*(\[!\w+\][+-]?|[-*+]|\d+[.)]|#{1,6})?(\s+\[[ xX]\])?\s*$/;
/** Whether there is writing before the slash on its line. */
const written = (state: EditorState, slash: number) => !MARKERS.test(state.sliceDoc(state.doc.lineAt(slash).from, slash));
/** Inside a `[[` still being typed, a slash is part of the page's name. */
const linking = (state: EditorState, slash: number) => /\[\[[^\]]*$/.test(state.sliceDoc(state.doc.lineAt(slash).from, slash));

// where the menu was last closed with Escape: that slash stays ordinary text
const dismiss = StateEffect.define<number>();
const dismissed = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    if (at !== null) at = tr.changes.mapPos(at, 1, MapMode.TrackAfter);
    for (const e of tr.effects) if (e.is(dismiss)) at = e.value;
    return at;
  },
});

/** The slash the open menu belongs to, and what is typed after it. */
function open(view: EditorView) {
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  const m = completionStatus(view.state) && QUERY.exec(line.text.slice(0, head - line.from));
  if (!m) return null;
  const slash = line.from + m.index + m[0].indexOf("/");
  if (linking(view.state, slash)) return null; // the open list is the page suggestions
  return { slash, query: view.state.sliceDoc(slash + 1, head), written: written(view.state, slash) };
}

/** Goes before the other editor keys and `autocompletion`: both run after these have had a look. */
export const slashKeys = [
  dismissed,
  Prec.highest(keymap.of([
    {
      key: "Escape",
      run: (view) => {
        const m = open(view);
        if (m) view.dispatch({ effects: dismiss.of(m.slash) });
        return false; // the suggestion list's own Escape closes it
      },
    },
    {
      // a lone slash at the end of some writing: Enter is still just Enter, unless a command
      // was moved to with the arrows
      key: "Enter",
      run: (view) => {
        const m = open(view);
        if (m && !m.query && m.written && !selectedCompletionIndex(view.state)) closeCompletion(view);
        return false;
      },
    },
  ])),
];

const icons = new WeakMap<Completion, IconC>();
const drawn = new Map<IconC, HTMLElement>();

/** The little icon box beside each command (other suggestion lists get none). */
export const slashIcon = {
  position: 20,
  render(completion: Completion) {
    const C = icons.get(completion);
    if (!C) return null;
    let el = drawn.get(C);
    if (!el) {
      el = document.createElement("span");
      el.className = "cm-slash-icon";
      render(() => <C size={15} />, el);
      drawn.set(C, el);
    }
    return el.cloneNode(true);
  },
};

/** Typing in a private toggle must not open a list on the page around it. */
export const elsewhere = (ctx: CompletionContext) =>
  !!ctx.view && document.activeElement !== ctx.view.contentDOM && ctx.view.dom.contains(document.activeElement);

export function slashCommands(ctx: CompletionContext): CompletionResult | null {
  const m = ctx.matchBefore(QUERY);
  if (!m || elsewhere(ctx)) return null;
  const slash = m.from + m.text.indexOf("/");
  if (literal(ctx.state, slash) || linking(ctx.state, slash) || ctx.state.field(dismissed, false) === slash) return null;
  const query = ctx.state.sliceDoc(slash + 1, ctx.pos).toLowerCase();
  if (/\s$/.test(query)) return null; // a finished word: Enter means a new line
  // a toggle's title and a table row only take what fits inside a line
  const inlineOnly = keptAt(ctx.state, ctx.state.doc.lineAt(slash).number) < 0 || inTable(ctx.state, slash);
  // after some writing, a letter or two is more likely prose ("/s", "and /or") than a command
  const casual = written(ctx.state, slash) && query.length > 0 && query.length < 3;
  const nested = ctx.state.facet(inPrivate);
  const found = COMMANDS.filter((c) => (!inlineOnly || c.inline) && !(nested && c.run === insertPrivate) && (!casual || c.words.includes(query)))
    .map((c) => ({ c, s: score(c, query) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s);
  if (!found.length) return null;
  return {
    from: slash + 1,
    filter: false, // matched above, on the other words too
    options: found.map(({ c }) => {
      const option: Completion = {
        label: c.name,
        detail: c.hint,
        // under headings while browsing; best match first while searching
        section: query ? undefined : c.section,
        apply: (view, completion, from, end) => {
          // The slash goes. A command for the whole line (or a footnote) also takes the space that
          // would be left at its end; text put into the line keeps it.
          const line = view.state.doc.lineAt(from);
          const start = from - 1;
          const before = line.text.slice(0, start - line.from);
          const space = (!c.inline || c.name === "Footnote") && end === line.to && /[^\s>] $/.test(before) && !MARKERS.test(before);
          const remove = { changes: { from: space ? start - 1 : start, to: end }, userEvent: "input.complete" };
          const picked = pickedCompletion.of(completion);
          // a private toggle is written later, from its dialog, so it needs the real editor
          if (c.run === insertPrivate) { view.dispatch({ ...remove, annotations: picked }); c.run(view); }
          else asOne(view, (v) => { v.dispatch(remove); c.run(v); }, [picked]);
        },
      };
      icons.set(option, c.icon);
      return option;
    }),
  };
}
