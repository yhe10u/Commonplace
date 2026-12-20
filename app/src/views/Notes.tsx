// Notes / Zettelkasten: atomic Markdown notes with types, an inbox for fleeting
// captures, backlinks, unlinked mentions, Luhmann sequences and a local graph.
import { Show } from "solid-js";
import { Counts } from "../components/Counts";
import { route, setCaptureOpen, setRoute } from "../lib/store";
import GraphView from "../components/GraphView";
import { G } from "../components/Icon";
import TemplateEditor from "../components/TemplateEditor";
import { useNotes } from "./notes/useNotes";
import { Sidebar } from "./notes/Sidebar";
import { NotePane } from "./notes/NotePane";
import { Connections } from "./notes/Connections";

import { newNote } from "./notes/model";
export { newNote, folderOf, KIND_LABEL } from "./notes/model";

export default function Notes() {
  const s = useNotes();
  const { counts, filter, Menu, wrap, newMenu, editing, setEditing } = s;
  return (
    <section class="view" style={{ "padding-bottom": "0" }}>
      <div class="top">
        <div><h1>Notes</h1><Counts items={[[counts()?.total ?? 0, "note|notes"], [counts()?.byKind.fleeting ?? 0, "in inbox"]]} /></div>
        <div class="acts">
          <Show when={filter() !== "graph"}><Menu /></Show>
          <button class={`btn ${filter() === "graph" ? "on" : ""}`} onClick={() => setRoute({ ...route(), filter: filter() === "graph" ? "all" : "graph", note: undefined })} title="Map of every page and link"><G c="◎" /> Graph</button>
          <button class="btn" onClick={() => setCaptureOpen(true)} title="⌘⇧N"><G c="✦" /> Capture</button>
          <span class="split">
            <button class="btn pri" onClick={() => newNote()} title="⌘N"><G c="＋" /> New note</button>
            <button class="btn pri" onClick={newMenu} title="New note from a template"><G c="▾" /></button>
          </span>
        </div>
      </div>
      <Show when={filter() === "graph"}><GraphView /></Show>
      <div class={wrap().class} style={{ ...wrap().style, ...(filter() === "graph" ? { display: "none" } : {}) }}>
        <Sidebar s={s} />
        <NotePane s={s} />
        <Connections s={s} />
      </div>
      <Show when={editing()}>{(ed) => <TemplateEditor target="note" name={ed().name} isDefault={ed().isDefault} onClose={() => setEditing(null)} />}</Show>
    </section>
  );
}
