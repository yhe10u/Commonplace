// Notes / Zettelkasten: atomic Markdown notes with types, an inbox for fleeting
// captures, backlinks, unlinked mentions, Luhmann sequences and a local graph.
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { api, type Note, type NoteKind, type NoteSummary } from "../lib/api";
import { relative, ymd } from "../lib/dates";
import {
  bump, dataVersion, externalChange, fail, followLink, openJournal, openHabit, openNote, route, setCaptureOpen, setRoute, toast,
} from "../lib/store";
import Editor from "../components/Editor";
import LocalGraph, { GRAPH_LEGEND, kindColor } from "../components/Graph";
import GraphView from "../components/GraphView";
import { openMenu } from "../components/ui";
import { ask, askText } from "../components/Dialog";
import { G } from "../components/Icon";
import { ChevronRight, Folder, FolderOpen, FolderPlus } from "lucide-solid";
import { startPointerDrag } from "../lib/drag";

export const KIND_LABEL: Record<NoteKind, string> = { fleeting: "Fleeting", literature: "Literature", permanent: "Permanent", moc: "Map of content" };
const KIND_HELP: Record<NoteKind, string> = {
  fleeting: "A quick capture. Process it later into a permanent note, or delete it.",
  literature: "Notes on a source, in your own words. Add the source below.",
  permanent: "One idea, in your own words, linked to related ideas.",
  moc: "A map: an index note that links and orders the notes on a topic.",
};
const FILTERS: { key: string; label: string; kind?: NoteKind }[] = [
  { key: "inbox", label: "Inbox", kind: "fleeting" },
  { key: "all", label: "All notes" },
  { key: "permanent", label: "Permanent", kind: "permanent" },
  { key: "literature", label: "Literature", kind: "literature" },
  { key: "moc", label: "Maps", kind: "moc" },
];

export const newNote = async (kind: NoteKind = "permanent", folder?: string) => {
  try {
    const n = await api.noteCreate("", kind, undefined, folder);
    bump();
    openNote(n.path);
    setTimeout(() => {
      const el = document.querySelector<HTMLInputElement>(".title-input");
      el?.focus();
      el?.select();
    }, 80);
  } catch (e) { fail(e); }
};

/** The folder a note lives in, relative to Notes/ ("" = top level). */
export const folderOf = (path: string) => {
  const rest = path.startsWith("Notes/") ? path.slice(6) : path;
  const i = rest.lastIndexOf("/");
  return i < 0 ? "" : rest.slice(0, i);
};
const folderName = (f: string) => f.split("/").pop() || "Notes";

// which folders are folded shut (open is the default), kept between launches
const [closed, setClosedSignal] = createSignal<Set<string>>(new Set(JSON.parse(localStorage.getItem("ltms-notes-closed") ?? "[]")));
const saveClosed = (s: Set<string>) => { setClosedSignal(s); localStorage.setItem("ltms-notes-closed", JSON.stringify([...s])); };
const toggleFolder = (f: string) => { const s = new Set(closed()); s.has(f) ? s.delete(f) : s.add(f); saveClosed(s); };
const openFolder = (f: string) => {
  // open f and every folder above it
  const s = new Set(closed());
  let changed = false;
  for (let p = f; p; p = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") if (s.delete(p)) changed = true;
  if (changed) saveClosed(s);
};

export default function Notes() {
  const filter = () => route().filter ?? "all";
  const [tag, setTag] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal("");
  const [note, setNote] = createSignal<Note | null>(null);
  const [titleDraft, setTitleDraft] = createSignal("");
  const [editorKey, setEditorKey] = createSignal("");
  const [status, setStatus] = createSignal("");
  const [tagDraft, setTagDraft] = createSignal("");
  let dirty = false;
  let timer: number | undefined;
  let editorApi: { insert: (t: string) => void; reveal: (a: string) => boolean } | undefined;

  // ---------- load & save ----------
  const flush = async () => {
    clearTimeout(timer);
    const n = note();
    if (!dirty || !n) return;
    dirty = false;
    setStatus("Saving…");
    try {
      await api.noteSave(n); // title unchanged here; renames happen in commitTitle
      setStatus("✓ Saved");
      bump();
    } catch (e) {
      dirty = true;
      setStatus("Not saved");
      fail(e);
    }
  };
  const change = (patch: Partial<Note>, immediate = false) => {
    const n = note();
    if (!n) return;
    setNote({ ...n, ...patch });
    dirty = true;
    setStatus("Editing…");
    clearTimeout(timer);
    timer = window.setTimeout(flush, immediate ? 0 : 700);
  };
  const load = async (path: string | undefined) => {
    await flush();
    if (!path) { setNote(null); return; }
    try {
      const n = await api.noteGet(path);
      dirty = false;
      setNote(n);
      setTitleDraft(n.title);
      setStatus("✓ Saved");
      setEditorKey(`${path}:${Date.now()}`);
      // arrived through [[Note#^block]] or [[Note#Heading]]: jump there
      const anchor = route().anchor;
      if (anchor) setTimeout(() => { if (!editorApi?.reveal(anchor)) toast("That paragraph or heading isn't in this note anymore"); }, 60);
    } catch (e) {
      setNote(null);
      fail(e);
    }
  };
  // reload only when the route points at a different file than the one open
  createEffect(on(() => [route().note, route().anchor] as const, ([p, a]) => {
    if (p !== note()?.path) load(p);
    else if (a) editorApi?.reveal(a);
  }));
  onCleanup(() => { flush(); });

  const commitTitle = async () => {
    const n = note();
    const t = titleDraft().trim();
    if (!n || !t || t === n.title) return setTitleDraft(n?.title ?? "");
    await flush();
    try {
      const saved = await api.noteSave({ ...n, title: t });
      setNote({ ...n, title: saved.title, path: saved.path });
      setTitleDraft(saved.title);
      setRoute({ ...route(), note: saved.path });
      bump();
      if (saved.path !== n.path) toast(`Renamed. Links to “${n.title}” were updated.`);
    } catch (e) { fail(e); setTitleDraft(n.title); }
  };

  createEffect(on(externalChange, (c) => {
    const n = note();
    if (!n || !c.paths.includes(n.path)) return;
    if (dirty) return toast("This note changed on disk. Your unsaved edits were kept.");
    load(n.path);
  }, { defer: true }));

  // ---------- data ----------
  const kindFilter = () => FILTERS.find((f) => f.key === filter())?.kind;
  const [list] = createResource(() => [filter(), tag(), dataVersion()] as const, ([, t]) => api.notes(kindFilter(), t ?? undefined));
  const [counts] = createResource(dataVersion, () => api.noteCounts());
  const [hits] = createResource(() => (query().trim().length >= 2 ? query().trim() : null), (q) => api.search(q, "note", 40));
  const pathKey = () => (note() ? `${note()!.path}|${dataVersion()}` : null);
  const [backlinks] = createResource(pathKey, (k) => api.backlinks(k.split("|")[0]));
  const [unlinked] = createResource(pathKey, (k) => api.noteUnlinked(k.split("|")[0]));
  const [graph] = createResource(pathKey, (k) => api.noteGraph(k.split("|")[0], 2));
  const [sequence] = createResource(pathKey, (k) => api.noteSequence(k.split("|")[0]));
  const [related] = createResource(pathKey, (k) => api.noteRelated(k.split("|")[0]));
  const words = createMemo(() => (note()?.body.match(/[\p{L}\p{N}]+/gu) ?? []).length);
  const [folders] = createResource(dataVersion, () => api.noteFolders());
  const [dropOn, setDropOn] = createSignal<string | null>(null);
  // the open note's folder is always unfolded, so you can see where it lives
  createEffect(on(() => note()?.path, (p) => { if (p) openFolder(folderOf(p)); }));

  // ---------- folders ----------
  const filtered = () => !!(kindFilter() || tag());
  type Tree = { path: string; folders: Tree[]; notes: NoteSummary[]; count: number };
  const tree = createMemo<Tree>(() => {
    const nodes = new Map<string, Tree>();
    const node = (path: string): Tree => {
      let t = nodes.get(path);
      if (!t) {
        t = { path, folders: [], notes: [], count: 0 };
        nodes.set(path, t);
        if (path) node(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "").folders.push(t);
      }
      return t;
    };
    node("");
    for (const f of folders() ?? []) node(f);
    for (const n of list() ?? []) node(folderOf(n.path)).notes.push(n);
    const count = (t: Tree): number => (t.count = t.notes.length + t.folders.reduce((a, c) => a + count(c), 0));
    count(node(""));
    const sort = (t: Tree) => { t.folders.sort((a, b) => folderName(a.path).localeCompare(folderName(b.path))); t.folders.forEach(sort); };
    sort(node(""));
    // while filtering by type or tag, hide folders with nothing that matches
    const prune = (t: Tree) => { t.folders = t.folders.filter((c) => (prune(c), c.count > 0)); };
    if (filtered()) prune(node(""));
    return node("");
  });

  const newFolder = async (parent = "") => {
    const name = await askText({ title: parent ? `New folder in “${folderName(parent)}”` : "New folder", placeholder: "Folder name", ok: "Create" });
    if (!name?.trim()) return;
    try {
      const f = await api.noteFolderCreate(parent ? `${parent}/${name.trim()}` : name.trim());
      openFolder(f);
      bump();
    } catch (e) { fail(e); }
  };
  const renameFolder = async (f: string) => {
    const name = await askText({ title: "Rename folder", value: folderName(f), ok: "Rename" });
    if (!name?.trim() || name.trim() === folderName(f)) return;
    try {
      await flush();
      const to = await api.noteFolderRename(f, name.trim());
      // keep fold state and the open note pointing at the new place
      const s = new Set([...closed()].map((c) => (c === f || c.startsWith(f + "/") ? to + c.slice(f.length) : c)));
      saveClosed(s);
      const n = note();
      if (n && (folderOf(n.path) === f || folderOf(n.path).startsWith(f + "/"))) {
        const path = `Notes/${to}${n.path.slice(6 + f.length)}`;
        setNote({ ...n, path });
        setRoute({ ...route(), note: path });
      }
      bump();
    } catch (e) { fail(e); }
  };
  const deleteFolder = async (f: string) => {
    const up = f.includes("/") ? `“${folderName(f.slice(0, f.lastIndexOf("/")))}”` : "the top level";
    if (!(await ask({ title: `Delete folder “${folderName(f)}”?`, message: `Nothing inside is deleted: its notes and folders move up to ${up}.`, ok: "Delete folder", danger: true }))) return;
    try {
      await flush();
      const n = note();
      await api.noteFolderDelete(f);
      if (n && (folderOf(n.path) === f || folderOf(n.path).startsWith(f + "/"))) {
        const parent = f.includes("/") ? f.slice(0, f.lastIndexOf("/")) + "/" : "";
        const path = `Notes/${parent}${n.path.slice(6 + f.length + 1)}`;
        setNote({ ...n, path });
        setRoute({ ...route(), note: path });
      }
      bump();
    } catch (e) { fail(e); }
  };
  const moveNote = async (path: string, folder: string) => {
    if (folderOf(path) === folder) return;
    try {
      if (note()?.path === path) await flush();
      const to = await api.noteMove(path, folder);
      if (note()?.path === path) { setNote({ ...note()!, path: to }); setRoute({ ...route(), note: to }); }
      openFolder(folder);
      bump();
      toast(folder ? `Moved to ${folderName(folder)}` : "Moved to the top level");
    } catch (e) { fail(e); }
  };
  const folderMenu = (ev: MouseEvent, f: string) => openMenu(ev, [
    { label: "New note here", icon: "＋", action: () => newNote("permanent", f) },
    { label: "New folder inside…", icon: "📁", action: () => newFolder(f) },
    { label: "Rename…", icon: "✎", action: () => renameFolder(f) },
    { sep: true, label: "" },
    { label: "Delete folder", icon: "🗑", danger: true, action: () => deleteFolder(f) },
  ]);
  // "Move to…": a second menu at the same spot, listing every folder
  const moveMenu = (x: number, y: number, path: string) => setTimeout(() => openMenu(new MouseEvent("contextmenu", { clientX: x, clientY: y }), [
    { label: "Top level", icon: "⌂", action: () => moveNote(path, "") },
    ...(folders() ?? []).map((f) => ({ label: "  ".repeat(f.split("/").length - 1) + folderName(f), icon: "📁", action: () => moveNote(path, f) })),
    { sep: true, label: "" },
    { label: "New folder…", icon: "＋", action: async () => {
      const name = await askText({ title: "New folder", placeholder: "Folder name", ok: "Create and move" });
      if (!name?.trim()) return;
      try { const f = await api.noteFolderCreate(name.trim()); await moveNote(path, f); } catch (e) { fail(e); }
    } },
  ]), 0);
  const dragNote = (e: PointerEvent, path: string) => startPointerDrag(e, {
    onOver: (t) => setDropOn(t),
    onDrop: (t) => { if (t.startsWith("folder:")) moveNote(path, t.slice(7)); },
  });

  const NoteRow = (p: { n: NoteSummary }) => (
    <div role="button" tabindex="0" class={`li ${p.n.path === note()?.path ? "on" : ""}`}
      onPointerDown={(e) => dragNote(e, p.n.path)}
      onClick={() => openNote(p.n.path, filter())}
      onContextMenu={(e) => openMenu(e, [{ label: "Move to…", icon: "→", action: () => moveMenu(e.clientX, e.clientY, p.n.path) }])}>
      <div class="d"><i class="kdot" style={{ background: kindColor(p.n.kind) }} />{relative(ymd(new Date(p.n.updated)))}
        <Show when={p.n.seq}><span class="seq">{p.n.seq}</span></Show>
        <Show when={p.n.linksIn}><span class="spacer" title="Linked from"><G c="↙" /> {p.n.linksIn}</span></Show>
      </div>
      <div class="t">{p.n.title}</div>
      <div class="x">{p.n.excerpt || <span class="faint">Empty</span>}</div>
    </div>
  );
  const FolderNode = (p: { t: Tree }) => {
    const open = () => !closed().has(p.t.path);
    return (
      <div class="nfolder">
        <div role="button" tabindex="0" class={`nf-row ${dropOn() === "folder:" + p.t.path ? "drop" : ""}`} data-drop={"folder:" + p.t.path}
          aria-expanded={open()}
          onClick={() => toggleFolder(p.t.path)}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleFolder(p.t.path); } }}
          onContextMenu={(e) => folderMenu(e, p.t.path)}>
          <ChevronRight size={14} class={`nf-chev ${open() ? "open" : ""}`} />
          <Show when={open()} fallback={<Folder size={15} />}><FolderOpen size={15} /></Show>
          <span class="nf-name">{folderName(p.t.path)}</span>
          <span class="nf-count">{p.t.count}</span>
          <button class="icon-btn nf-more" title="Folder options" onClick={(e) => { e.stopPropagation(); folderMenu(e, p.t.path); }}><G c="⋯" /></button>
        </div>
        <Show when={open()}>
          <div class="nf-kids">
            <For each={p.t.folders}>{(c) => <FolderNode t={c} />}</For>
            <For each={p.t.notes}>{(n) => <NoteRow n={n} />}</For>
            <Show when={!p.t.folders.length && !p.t.notes.length}><div class="nf-empty">Empty. Drag notes here.</div></Show>
          </div>
        </Show>
      </div>
    );
  };

  // ---------- actions ----------
  const setKind = (kind: NoteKind) => change({ kind }, true);
  const addTag = () => {
    const t = tagDraft().trim().replace(/^#/, "").replace(/,/g, "");
    setTagDraft("");
    if (t && note() && !note()!.tags.includes(t)) change({ tags: [...note()!.tags, t] }, true);
  };
  const remove = async () => {
    const n = note();
    if (!n || !(await ask({ title: `Delete “${n.title}”?`, message: "The file moves to your vault's .ltms/trash folder. Links to it will show as missing.", ok: "Delete", danger: true }))) return;
    try {
      dirty = false;
      await api.noteDelete(n.path);
      bump();
      openNote(undefined, filter());
      toast("Note moved to .ltms/trash");
    } catch (e) { fail(e); }
  };
  const continueThought = async () => {
    const n = note();
    if (!n) return;
    const title = await askText({ title: "Continue this thought", message: `A new note that follows on from “${n.title}”. It gets the next sequence number.`, placeholder: "Title of the next idea", ok: "Create" });
    if (!title?.trim()) return;
    try {
      await flush();
      const c = await api.noteContinue(n.path, title.trim());
      bump();
      openNote(c.path);
    } catch (e) { fail(e); }
  };
  const linkMention = async (src: string) => {
    try {
      if (await api.noteLinkMention(src, note()!.title)) { toast("Linked"); bump(); }
    } catch (e) { fail(e); }
  };
  const openAny = (path: string, module: string, title?: string) => {
    if (module === "note") openNote(path);
    else if (module === "journal") openJournal(path.split("/").pop()!.replace(".md", ""));
    else if (module === "habit") title ? followLink(title) : openHabit();
    else if (title) followLink(title);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey && e.key === "s") { e.preventDefault(); flush(); }
  };
  onMount(() => window.addEventListener("keydown", onKey));
  onCleanup(() => window.removeEventListener("keydown", onKey));

  const hl = (s: string) => s.split(/(«[^»]*»)/).map((part) => (part.startsWith("«") ? <span class="hl">{part.slice(1, -1)}</span> : part));

  return (
    <section class="view" style={{ "padding-bottom": "0" }}>
      <div class="top">
        <div><h1>Notes</h1><div class="sub">{counts()?.total ?? 0} notes · {counts()?.byKind.fleeting ?? 0} in the inbox · one Markdown file per idea</div></div>
        <div class="acts">
          <button class={`btn ${filter() === "graph" ? "on" : ""}`} onClick={() => setRoute({ ...route(), filter: filter() === "graph" ? "all" : "graph", note: undefined })} title="Map of every page and link"><G c="◎" /> Graph</button>
          <button class="btn" onClick={() => setCaptureOpen(true)} title="⌘⇧N"><G c="✦" /> Capture</button>
          <button class="btn pri" onClick={() => newNote()} title="⌘N"><G c="＋" /> New note</button>
        </div>
      </div>
      <Show when={filter() === "graph"}><GraphView /></Show>
      <div class="jwrap" style={filter() === "graph" ? { display: "none" } : undefined}>
        {/* ---------- left: filters + list ---------- */}
        <div class="jcol jlist">
          <div class="nfilters">
            <For each={FILTERS}>
              {(f) => (
                <button class={filter() === f.key ? "on" : ""} onClick={() => setRoute({ ...route(), filter: f.key })}>
                  <Show when={f.kind}><i style={{ background: kindColor(f.kind!) }} /></Show>
                  {f.label}
                  <span>{f.kind ? counts()?.byKind[f.kind] ?? 0 : counts()?.total ?? 0}</span>
                </button>
              )}
            </For>
          </div>
          <Show when={counts()?.tags.length}>
            <div class="tagcloud">
              <For each={counts()!.tags.slice(0, 14)}>
                {([t, n]) => <button class={tag() === t ? "on" : ""} onClick={() => setTag(tag() === t ? null : t)}>#{t} <span>{n}</span></button>}
              </For>
            </div>
          </Show>
          <input class="input" placeholder="⌕ Search notes…" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
          <Show when={query().trim().length >= 2} fallback={
            <>
              <div class={`nf-head ${dropOn() === "folder:" ? "drop" : ""}`} data-drop="folder:">
                <span>Folders</span>
                <button class="icon-btn" title="New folder" onClick={() => newFolder()}><FolderPlus size={15} /></button>
              </div>
              <For each={tree().folders}>{(t) => <FolderNode t={t} />}</For>
              <For each={tree().notes}>{(n) => <NoteRow n={n} />}</For>
              <Show when={!list()?.length}><div class="empty">{filter() === "inbox" ? "Inbox zero. Capture ideas with ⌘⇧N." : "No notes here yet."}</div></Show>
            </>
          }>
            <For each={hits()} fallback={<div class="empty">No matches</div>}>
              {(h) => (
                <div role="button" tabindex="0" class="li" onClick={() => openNote(h.path, filter())}>
                  <div class="t">{h.title}</div>
                  <div class="x">{hl(h.snippet)}</div>
                </div>
              )}
            </For>
          </Show>
        </div>

        {/* ---------- center: the note ---------- */}
        <div class="editor-col">
          <Show when={note()} fallback={<NotesHome onNew={() => newNote()} />}>
            {(n) => (
              <div class="editor-inner">
                <div class="jdate">
                  <span class="kind-seg">
                    <For each={Object.keys(KIND_LABEL) as NoteKind[]}>
                      {(k) => <button class={n().kind === k ? "on" : ""} style={{ "--kc": kindColor(k) }} onClick={() => setKind(k)} title={KIND_HELP[k]}>{KIND_LABEL[k]}</button>}
                    </For>
                  </span>
                  <Show when={n().seq}><span class="seq" title="Sequence number">{n().seq}</span></Show>
                  <button class="nf-chip" title="Move to another folder" onClick={(e) => moveMenu(e.clientX, e.clientY, n().path)}>
                    <Folder size={13} /> {folderOf(n().path).replace(/\//g, " / ") || "Top level"}
                  </button>
                  <button class="icon-btn spacer" title="More" onClick={(ev) => openMenu(ev, [
                    { label: "Continue this thought…", icon: "↳", action: continueThought },
                    { label: "Move to folder…", icon: "→", action: () => moveMenu(ev.clientX, ev.clientY, n().path) },
                    { label: "Copy link", icon: "⧉", action: () => navigator.clipboard.writeText(`[[${n().title}]]`) },
                    { label: "Show file in Finder", icon: "📁", action: () => api.reveal(n().path) },
                    { sep: true, label: "" },
                    { label: "Delete note", icon: "🗑", danger: true, action: remove },
                  ])}><G c="⋯" /></button>
                </div>
                <input
                  class="title-input"
                  value={titleDraft()}
                  onInput={(e) => setTitleDraft(e.currentTarget.value)}
                  onBlur={commitTitle}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } if (e.key === "Escape") { setTitleDraft(n().title); e.currentTarget.blur(); } }}
                  placeholder="Title (one idea)"
                />
                <Show when={n().kind === "fleeting"}>
                  <div class="process">
                    <span><G c="📥" /> In your inbox.</span>
                    <span class="faint">Process it:</span>
                    <button class="btn sm" onClick={() => setKind("permanent")}><G c="→" /> Permanent</button>
                    <button class="btn sm" onClick={() => setKind("literature")}><G c="→" /> Literature</button>
                    <button class="btn sm ghost danger" onClick={remove}>Delete</button>
                  </div>
                </Show>
                <div class="props">
                  <span class="pk"># Tags</span>
                  <span class="pv">
                    <For each={n().tags}>{(t) => <span class="chip">{t}<button onClick={() => change({ tags: n().tags.filter((x) => x !== t) }, true)}><G c="✕" /></button></span>}</For>
                    <input class="tag-input" placeholder="+ add tag" value={tagDraft()}
                      onInput={(e) => { const v = e.currentTarget.value; v.endsWith(",") ? (setTagDraft(v), addTag()) : setTagDraft(v); }}
                      onKeyDown={(e) => { if (e.key === "Enter") addTag(); if (e.key === "Backspace" && !tagDraft() && n().tags.length) change({ tags: n().tags.slice(0, -1) }, true); }}
                      onBlur={addTag}
                    />
                  </span>
                  <Show when={n().kind === "literature" || n().source}>
                    <span class="pk"><G c="📚" /> Source</span>
                    <span class="pv"><input class="tag-input" style={{ width: "100%" }} placeholder="Book, article, video, URL…" value={n().source} onInput={(e) => change({ source: e.currentTarget.value })} /></span>
                  </Show>
                </div>
                <Editor
                  value={n().body}
                  docKey={editorKey()}
                  onChange={(body) => change({ body })}
                  onFollow={followLink}
                  pageTitle={n().title}
                  ref={(a) => (editorApi = a)}
                  placeholder="Write one idea in your own words. Type [[ to link another note, a day, or a habit. Right-click a paragraph to copy a link to it; ![[Note]] on its own line shows a note inline."
                />
                <div class="jfoot">
                  <span>{words()} words</span>
                  <span>{status()}</span>
                  <span class="faint" title="Permanent id">id {n().id}</span>
                  <a class="spacer" onClick={() => api.reveal(n().path)} title="Show in Finder">{n().path}</a>
                </div>
              </div>
            )}
          </Show>
        </div>

        {/* ---------- right: connections ---------- */}
        <div class="jcol jside">
          <Show when={note()} fallback={<div class="card" style={{ padding: "14px" }}><div class="card-h">Connections</div><div class="faint" style={{ "font-size": "12px" }}>Open a note to see what links to it, what mentions it, and its neighbourhood.</div></div>}>
            <div class="card">
              <div class="card-h"><G c="◎" /> Local graph<span class="more">2 links deep</span></div>
              <Show when={graph()?.nodes.length && graph()!.nodes.length > 1} fallback={<div class="faint" style={{ "font-size": "12px" }}>No links yet. Link this note to others with [[…]].</div>}>
                <LocalGraph graph={graph()!} center={note()!.path} onOpen={(p, m) => openAny(p, m)} />
                <div class="graph-legend"><For each={GRAPH_LEGEND}>{([k, l]) => <span><i style={{ background: kindColor(k) }} />{l}</span>}</For></div>
              </Show>
            </div>

            <div class="card">
              <div class="card-h"><G c="↙" /> Linked mentions<span class="more">{backlinks()?.length ?? 0}</span></div>
              <For each={backlinks()} fallback={<div class="faint" style={{ "font-size": "12px" }}>Nothing links here yet.</div>}>
                {(b) => (
                  <div role="button" tabindex="0" class="li" onClick={() => openAny(b.path, b.module, b.title)}>
                    <div class="d"><i class="kdot" style={{ background: kindColor(b.module === "note" ? "permanent" : b.module) }} />{b.module === "journal" ? `Journal · ${b.date}` : b.module}</div>
                    <div class="t">{b.title || b.date}</div>
                    <div class="x">{b.snippet}</div>
                  </div>
                )}
              </For>
            </div>

            <Show when={unlinked()?.length}>
              <div class="card">
                <div class="card-h"><G c="⋯" /> Unlinked mentions<span class="more">{unlinked()!.length}</span></div>
                <For each={unlinked()}>
                  {(m) => (
                    <div class="li" style={{ cursor: "default" }}>
                      <div class="d">{m.module === "journal" ? "Journal" : m.module}<button class="btn sm spacer" onClick={() => linkMention(m.path)}>Link</button></div>
                      <div class="t" role="button" tabindex="0" style={{ cursor: "pointer" }} onClick={() => openAny(m.path, m.module, m.title)}>{m.title || m.path.split("/").pop()?.replace(".md", "")}</div>
                      <div class="x">{hl(m.snippet)}</div>
                    </div>
                  )}
                </For>
              </div>
            </Show>

            <Show when={related()?.length}>
              <div class="card">
                <div class="card-h"><G c="✦" /> Related<span class="more">not linked yet</span></div>
                <For each={related()}>
                  {(r) => (
                    <div class="li" style={{ cursor: "default" }}>
                      <div class="d"><i class="kdot" style={{ background: kindColor(r.kind) }} />{r.kind === "journal" ? "Journal" : r.kind === "record" ? "Collection" : r.kind}
                        <button class="btn sm spacer" title="Add a link to it at the end of this note" onClick={() => editorApi?.insert(`\n- Related: [[${r.kind === "journal" ? r.path.split("/").pop()!.replace(".md", "") : r.title}]]`)}><G c="＋" /> link</button>
                      </div>
                      <div class="t" role="button" tabindex="0" style={{ cursor: "pointer" }} onClick={() => openAny(r.path, r.kind === "journal" ? "journal" : r.kind === "record" ? "record" : "note", r.title)}>{r.title}</div>
                      <div class="x">{r.excerpt}</div>
                    </div>
                  )}
                </For>
              </div>
            </Show>

            <div class="card">
              <div class="card-h"><G c="↳" /> Sequence</div>
              <Show when={sequence()?.parent}>
                {(p) => <div role="button" tabindex="0" class="li" onClick={() => openNote(p().path)}><div class="d">Continues <span class="seq">{p().seq}</span></div><div class="t">{p().title}</div></div>}
              </Show>
              <For each={sequence()?.children}>
                {(c) => <div role="button" tabindex="0" class="li" onClick={() => openNote(c.path)}><div class="d">Continued by <span class="seq">{c.seq}</span></div><div class="t">{c.title}</div></div>}
              </For>
              <Show when={!sequence()?.parent && !sequence()?.children.length}>
                <div class="faint" style={{ "font-size": "12px", "margin-bottom": "8px" }}>Build a chain of thought: each continuation gets a Luhmann-style number (1 → 1a → 1a1).</div>
              </Show>
              <button class="btn sm" onClick={continueThought}><G c="↳" /> Continue this thought</button>
            </div>
          </Show>
        </div>
      </div>
    </section>
  );
}

function NotesHome(p: { onNew: () => void }) {
  const [random, { refetch }] = createResource(dataVersion, () => api.noteRandom());
  return (
    <div class="editor-inner notes-home">
      <h2>Your second brain</h2>
      <p>Write one idea per note, in your own words, and link it to the notes it relates to. Over time the links matter more than the folders.</p>
      <div class="steps">
        <div><b>1 · Capture</b>Press <kbd>⌘⇧N</kbd> anywhere to drop a thought in the Inbox.</div>
        <div><b>2 · Process</b>Turn inbox items into permanent notes, or delete them.</div>
        <div><b>3 · Connect</b>Type <kbd>[[</kbd> to link notes, journal days and habits.</div>
      </div>
      <Show when={random()}>
        {(r) => (
          <div class="card" style={{ padding: "14px", "margin-top": "18px" }}>
            <div class="card-h"><G c="✦" /> Rediscover<button class="more icon-btn" onClick={refetch} title="Another"><G c="↻" /></button></div>
            <div role="button" tabindex="0" class="li" onClick={() => openNote(r().path)}>
              <div class="t">{r().title}</div><div class="x">{r().excerpt}</div>
            </div>
          </div>
        )}
      </Show>
      <button class="btn pri" style={{ "margin-top": "18px" }} onClick={p.onNew}><G c="＋" /> New note</button>
    </div>
  );
}
