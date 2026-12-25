// The folder tree in the note list: building it, making, renaming and deleting folders,
// moving notes between them (menu or drag), and the rows it draws.
import { createEffect, createMemo, createResource, createSignal, For, on, Show } from "solid-js";
import { api, type Note, type NoteKind, type NoteSummary } from "../../lib/api";
import { relative, ymd } from "../../lib/dates";
import { bump, dataVersion, fail, openNote, route, setRoute, toast } from "../../lib/store";
import { kindColor } from "../../components/Graph";
import { openMenu } from "../../components/ui";
import { ask, askText } from "../../components/Dialog";
import { Lock } from "lucide-solid";
import { G } from "../../components/Icon";
import { ChevronRight, Folder, FolderOpen } from "lucide-solid";
import { startPointerDrag } from "../../lib/drag";
import { newNote, folderOf, folderName, closed, saveClosed, toggleFolder, openFolder } from "./model";
import type { Setter } from "solid-js";

type Tree = { path: string; folders: Tree[]; notes: NoteSummary[]; count: number };

export function useFolders(p: { note: () => Note | null; setNote: Setter<Note | null>; flush: () => Promise<boolean>; list: () => NoteSummary[] | undefined; filter: () => string; kindFilter: () => NoteKind | undefined }) {
  const { note, setNote, flush, list, filter, kindFilter } = p;
  const [folders] = createResource(dataVersion, () => api.noteFolders());
  const [dropOn, setDropOn] = createSignal<string | null>(null);
  // the open note's folder is always unfolded, so you can see where it lives
  createEffect(on(() => note()?.path, (p) => { if (p) openFolder(folderOf(p)); }));
  // ---------- folders ----------
  const filtered = () => !!kindFilter();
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
    // while showing one type, hide folders with nothing of that type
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
      await api.noteFolderDelete(f);
      const n = note(); // read afterwards, with anything typed meanwhile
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
      <div class="t">{p.n.locked && <span class="lk-badge"><Lock size={12} /></span>}{p.n.title}</div>
      <div class="x">{p.n.locked ? <span class="faint">Locked</span> : p.n.excerpt || <span class="faint">Empty</span>}</div>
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
  return { folders, dropOn, setDropOn, tree, newFolder, renameFolder, deleteFolder, moveNote, folderMenu, moveMenu, dragNote, NoteRow, FolderNode };
}
