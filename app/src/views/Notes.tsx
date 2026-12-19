// Notes / Zettelkasten: atomic Markdown notes with types, an inbox for fleeting
// captures, backlinks, unlinked mentions, Luhmann sequences and a local graph.
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { Counts } from "../components/Counts";
import { api, type Note, type NoteKind, type NoteSummary, type Template } from "../lib/api";
import { addDays, dateWithYear, distance, isoWeek, MONTHS, parse, relative, shortDate, today, weekStart, ymd } from "../lib/dates";
import {
  bump, dataVersion, externalChange, fail, followLink, openJournal, openHabit, openNote, route, setCaptureOpen, setRoute, toast,
} from "../lib/store";
import Editor from "../components/Editor";
import Reader, { ReadToggle, type ReaderApi } from "../components/Reader";
import { readerOn, setReaderOn } from "../lib/store";
import LocalGraph, { GRAPH_LEGEND, kindColor } from "../components/Graph";
import GraphView from "../components/GraphView";
import { openMenu } from "../components/ui";
import { ask, askText } from "../components/Dialog";
import { RecordCover } from "../components/RecordCover";
import { OpenModeSwitch, openMode } from "../lib/openMode";
import { LoginForm } from "../components/LoginForm";
import { composeLogin, emptyLogin, parseLogin } from "../lib/logins";
import { ChangeSoloDialog, ensureUnlocked, hideTitles, lockInfo, LockedNote, lockNow, requestSoloLock } from "../components/LockUI";
import { Lock } from "lucide-solid";
import { G } from "../components/Icon";
import { ChevronRight, Folder, FolderOpen, FolderPlus } from "lucide-solid";
import { startPointerDrag } from "../lib/drag";
import TemplateEditor from "../components/TemplateEditor";
import { makeLayout } from "../components/Layout";
import { closeness, ideas, turnOnIdeas, useIdeas } from "../lib/ideas";

export const KIND_LABEL: Record<NoteKind, string> = { fleeting: "Fleeting", literature: "Literature", permanent: "Permanent", moc: "Map of content", login: "Login" };
const KIND_HELP: Record<NoteKind, string> = {
  fleeting: "A quick capture. Process it later into a permanent note, or delete it.",
  literature: "Notes on a source, in your own words. Add the source below.",
  permanent: "One idea, in your own words, linked to related ideas.",
  moc: "A map: an index note that links and orders the notes on a topic.",
  login: "A saved login: website, username, password and one-time code. Always locked.",
};
const FILTERS: { key: string; label: string; kind?: NoteKind }[] = [
  { key: "inbox", label: "Inbox", kind: "fleeting" },
  { key: "all", label: "All notes" },
  { key: "permanent", label: "Permanent", kind: "permanent" },
  { key: "literature", label: "Literature", kind: "literature" },
  { key: "moc", label: "Maps", kind: "moc" },
  { key: "login", label: "Logins", kind: "login" },
];

// ---------- layout: column widths and which panels show ----------
const WIDGETS = [
  { id: "types", label: "Note types", side: "left" },
  { id: "find", label: "Search and filters", side: "left" },
  { id: "folders", label: "Folders and notes", side: "left" },
  { id: "echoes", label: "Thought this before", side: "right" },
  { id: "graph", label: "Local graph", side: "right" },
  { id: "mentions", label: "Linked mentions", side: "right" },
  { id: "unlinked", label: "Unlinked mentions", side: "right" },
  { id: "related", label: "Related, not linked yet", side: "right" },
  { id: "sequence", label: "Sequence", side: "right" },
  { id: "templates", label: "Templates", side: "right" },
] as const;
const layout = makeLayout("notes", WIDGETS, { left: 260, right: 280 });

/** Create a note and open it. It starts from `template`, or from the one set
 *  for new notes (Blank unless you picked another). */
const COVER_FIELD = { key: "cover", name: "cover", type: "url" } as const as any;
export const newNote = async (kind: NoteKind = "permanent", folder?: string, template?: string) => {
  try {
    const name = template ?? (await api.templates("note")).find((t) => t.isDefault)?.name ?? "Blank";
    const body = name === "Blank" ? "" : await api.noteTemplate(name, "");
    const n = await api.noteCreate("", kind, body, folder);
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
const [closed, setClosedSignal] = createSignal<Set<string>>(new Set(JSON.parse(localStorage.getItem("cp-notes-closed") ?? "[]")));
const saveClosed = (s: Set<string>) => { setClosedSignal(s); localStorage.setItem("cp-notes-closed", JSON.stringify([...s])); };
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
  const [query, setQuery] = createSignal("");
  const { shown, showSide, wrap, Handle, Menu } = layout;
  const [note, setNote] = createSignal<Note | null>(null);
  const [titleDraft, setTitleDraft] = createSignal("");
  const [editorKey, setEditorKey] = createSignal("");
  const [status, setStatus] = createSignal("");
  const [tagDraft, setTagDraft] = createSignal("");
  let dirty = false;
  let timer: number | undefined;
  let editorApi: { insert: (t: string) => void; reveal: (a: string) => boolean } | undefined;
  let readerApi: ReaderApi | undefined;
  const reveal = (a: string) => (readerOn() ? readerApi?.reveal(a) : editorApi?.reveal(a));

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
      if (anchor) setTimeout(() => { if (!reveal(anchor)) toast("That paragraph or heading isn't in this note anymore"); }, 60);
    } catch (e) {
      setNote(null);
      fail(e);
    }
  };
  // reload only when the route points at a different file than the one open
  createEffect(on(() => [route().note, route().anchor] as const, ([p, a]) => {
    if (p !== note()?.path) load(p);
    else if (a) reveal(a);
  }));
  onCleanup(() => { flush(); });
  // about to lock: save what's typed first; after a lock or unlock: show the note as it now is
  const beforeLock = (e: Event) => (e as CustomEvent<Promise<unknown>[]>).detail.push(flush());
  window.addEventListener("cp-before-lock", beforeLock);
  onCleanup(() => window.removeEventListener("cp-before-lock", beforeLock));
  createEffect(on(() => `${lockInfo().unlocked}:${lockInfo().soloOpen}`, () => { const p = note()?.path; if (p) load(p); }, { defer: true }));
  const [changingPw, setChangingPw] = createSignal(false);
  // a note opened as a centered window or full screen floats over the list
  const overlay = () => openMode() !== "side" && !!note();
  const closeNote = async () => { await flush(); setRoute({ ...route(), note: undefined }); };
  const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape" && overlay() && !document.querySelector(".modal, .ctx")) closeNote(); };
  window.addEventListener("keydown", onEsc);
  onCleanup(() => window.removeEventListener("keydown", onEsc));
  const lockThis = async () => {
    const n = note();
    if (!n || !(await ensureUnlocked())) return;
    await flush();
    try { const locked = await api.noteLock(n.path, hideTitles()); setNote(locked); setRoute({ ...route(), note: locked.path }); bump(); toast("Locked. Its text is now encrypted."); } catch (e) { fail(e); }
  };
  const lockSolo = async () => {
    const n = note();
    if (!n) return;
    await flush();
    const locked = await requestSoloLock(n.path);
    if (locked) { setNote(locked); setRoute({ ...route(), note: locked.path }); bump(); toast("Locked with its own password."); }
  };
  const removeLock = async () => {
    const n = note();
    if (!n) return;
    if (n.lock === "solo" ? !n.readable : !(await ensureUnlocked())) return n.lock === "solo" ? toast("Unlock this note first, then remove its lock.") : undefined;
    if (!(await ask({ title: "Remove the lock?", message: `“${n.title}” becomes an ordinary note again: its text is stored unencrypted, and shows up in search and for Claude.`, ok: "Remove lock", danger: true }))) return;
    try { const plain = await api.noteRemoveLock(n.path); setNote(plain); setRoute({ ...route(), note: plain.path }); setEditorKey(`${plain.path}:${Date.now()}`); setTitleDraft(plain.title); bump(); } catch (e) { fail(e); }
  };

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
      if (saved.path !== n.path) toast(`Renamed. Links to “${n.title}” were updated${(list() ?? []).some((x) => x.locked) ? ", except inside locked notes that are closed" : ""}.`);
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
  const [list] = createResource(() => [filter(), dataVersion()] as const, () => api.notes(kindFilter()));
  const [counts] = createResource(dataVersion, () => api.noteCounts());

  // ---------- filters: words or meaning, a year / month / week, tags ----------
  const [mode, setMode] = createSignal<"words" | "meaning">("words");
  const [period, setPeriod] = createSignal<"any" | "year" | "month" | "week">("any");
  const [anchor, setAnchor] = createSignal(today());
  const [tagsOn, setTagsOn] = createSignal<string[]>([]);
  const [allTags, setAllTags] = createSignal(false);
  const [tagList] = createResource(dataVersion, () => api.notesTags());
  const span = (): { from?: string; to?: string; label: string } => {
    const a = anchor();
    const y = a.slice(0, 4);
    switch (period()) {
      case "year": return { from: `${y}-01-01`, to: `${y}-12-31`, label: y };
      case "month": { const m = a.slice(0, 7); return { from: `${m}-01`, to: addDays(addDays(`${m}-01`, 31).slice(0, 7) + "-01", -1), label: `${MONTHS[parse(a).getMonth()]} ${y}` }; }
      case "week": { const s = weekStart(a); return { from: s, to: addDays(s, 6), label: `Week ${isoWeek(a)} — ${shortDate(s).replace(/^\w+, /, "")} – ${shortDate(addDays(s, 6)).replace(/^\w+, /, "")}, ${s.slice(0, 4)}` }; }
      default: return { label: "" };
    }
  };
  const stepPeriod = (n: number) => {
    const a = parse(anchor());
    if (period() === "year") a.setFullYear(a.getFullYear() + n);
    else if (period() === "month") { a.setDate(1); a.setMonth(a.getMonth() + n); }
    else a.setDate(a.getDate() + 7 * n);
    setAnchor(ymd(a));
  };
  const pickPeriod = (p: "any" | "year" | "month" | "week") => { setPeriod(p); setAnchor(note()?.created || today()); };
  const toggleTag = (t: string) => setTagsOn(tagsOn().includes(t) ? tagsOn().filter((x) => x !== t) : [...tagsOn(), t]);
  const filtering = () => shown("find") && (query().trim().length >= 2 || period() !== "any" || tagsOn().length > 0);
  const clearFilters = () => { setQuery(""); setPeriod("any"); setTagsOn([]); };
  const visibleTags = () => {
    const all = tagList() ?? [];
    const top = allTags() ? all : all.slice(0, 8);
    // a chosen tag stays visible even when it isn't among the top ones
    return top.concat(tagsOn().filter((t) => !top.some(([x]) => x === t)).map((t) => [t, 0] as [string, number]));
  };
  const [found] = createResource(
    () => (filtering() ? { q: query().trim(), m: mode(), ...span(), tags: tagsOn(), kind: kindFilter(), v: dataVersion() } : null),
    (f): Promise<NoteSummary[]> => (async () => {
      const rest = { from: f.from, to: f.to, tags: f.tags, kind: f.kind };
      if (f.m === "meaning" && f.q.length >= 2) {
        const [hits, allowed] = await Promise.all([api.ideasSearch(f.q, "note"), api.notesFind(rest)]);
        const byPath = new Map(allowed.map((n) => [n.path, n]));
        return hits.flatMap((h) => { const n = byPath.get(h.path); return n ? [{ ...n, excerpt: `«${h.then}»` }] : []; });
      }
      return api.notesFind({ query: f.q.length >= 2 ? f.q : "", ...rest });
    })().catch((e) => { fail(e); return [] as NoteSummary[]; }),
  );

  // ---------- idea engine: notes and journal days with the same idea ----------
  useIdeas();
  // re-ask a moment after typing stops, so the list follows what you write
  const [relKey, setRelKey] = createSignal<{ path: string; body: string } | null>(null);
  let relTimer: number | undefined;
  createEffect(on(() => [note()?.path, note()?.body, ideas()?.state] as const, ([p, b, st]) => {
    clearTimeout(relTimer);
    if (!p || st !== "ready") return;
    relTimer = window.setTimeout(() => setRelKey({ path: p, body: b ?? "" }), relKey()?.path === p ? 1500 : 0);
  }));
  onCleanup(() => clearTimeout(relTimer));
  // a failed lookup shows as "nothing close" instead of breaking the page
  const [echoes] = createResource(relKey, (k) => api.ideasRelatedNote(k.path, k.body).catch((e) => { console.error(e); return []; }));

  // ---------- templates ----------
  const [templates] = createResource(dataVersion, () => api.templates("note"));
  const [editing, setEditing] = createSignal<{ name: string | null; isDefault: boolean } | null>(null);
  const applyTemplate = async (name: string) => {
    const n = note();
    if (!n) return;
    try {
      const body = name === "Blank" ? "" : await api.noteTemplate(name, n.title);
      const empty = !n.body.trim();
      if (!body.trim()) {
        if (empty) return;
        if (!(await ask({ title: "Clear this note?", message: "The blank template empties the note's text. Title, type and tags stay.", ok: "Clear", danger: true }))) return;
      }
      if (empty || !body.trim()) {
        setNote({ ...n, body });
        setEditorKey(`${n.path}:${Date.now()}`);
        change({ body });
      } else {
        editorApi?.insert(`\n${body}`);
      }
    } catch (e) { fail(e); }
  };
  const templateMenu = (ev: MouseEvent, t: Template) => openMenu(ev, [
    ...(t.path ? [{ label: "Edit…", icon: "✎", action: () => setEditing({ name: t.name, isDefault: t.isDefault }) }] : []),
    { label: t.isDefault ? "New notes start with this" : "Use for new notes", icon: t.isDefault ? "✓" : "＋", action: async () => {
      if (t.isDefault) return;
      try { await api.templateDefault(t.name, "note"); bump(); toast(`New notes start with ${t.name}`); } catch (e) { fail(e); }
    } },
    ...(t.path ? [{ sep: true, label: "" }, { label: "Delete…", icon: "🗑", danger: true, action: async () => {
      if (!(await ask({ title: `Delete "${t.name}"?`, message: "The template file moves to your vault's .commonplace/trash folder.", ok: "Delete", danger: true }))) return;
      try { await api.templateDelete(t.name, "note"); bump(); } catch (e) { fail(e); }
    } }] : []),
  ]);
  /** A new Login: always locked, so the vault must be set up and unlocked first. */
  const newLogin = async () => {
    if (!(await ensureUnlocked())) return;
    try {
      const n = await api.loginCreate("New login", emptyLogin(), "", hideTitles());
      bump();
      openNote(n.path);
      setTimeout(() => { const el = document.querySelector<HTMLInputElement>(".title-input"); el?.focus(); el?.select(); }, 120);
    } catch (e) { fail(e); }
  };
  const newMenu = (ev: MouseEvent) => openMenu(ev, [
    { label: "Login (locked)", icon: "🔑", action: newLogin },
    { sep: true, label: "" },
    ...(templates() ?? []).map((t) => ({
      label: t.isDefault ? `${t.name} (new notes)` : t.name,
      icon: t.path ? t.icon || "—" : "▢",
      action: () => newNote("permanent", undefined, t.name),
    })),
    { sep: true, label: "" },
    { label: "New template…", icon: "＋", action: () => setEditing({ name: null, isDefault: false }) },
  ]);
  const pathKey = () => (note() ? `${note()!.path}|${dataVersion()}` : null);
  const [backlinks] = createResource(pathKey, (k) => api.backlinks(k.split("|")[0]));
  const [unlinked] = createResource(pathKey, (k) => api.noteUnlinked(k.split("|")[0]));
  const [graph] = createResource(pathKey, (k) => api.noteGraph(k.split("|")[0], 2));
  const [sequence] = createResource(pathKey, (k) => api.noteSequence(k.split("|")[0]));
  const [related] = createResource(pathKey, (k) => api.noteRelated(k.split("|")[0]));
  const isLogin = () => note()?.kind === "login" && note()?.readable;
  const login = createMemo(() => (isLogin() ? parseLogin(note()!.body) : null));
  const words = createMemo(() => ((login()?.rest ?? note()?.body ?? "").match(/[\p{L}\p{N}]+/gu) ?? []).length);
  const [folders] = createResource(dataVersion, () => api.noteFolders());
  const [dropOn, setDropOn] = createSignal<string | null>(null);
  // the open note's folder is always unfolded, so you can see where it lives
  createEffect(on(() => note()?.path, (p) => { if (p) openFolder(folderOf(p)); }));

  // ---------- folders ----------
  const filtered = () => !!kindFilter();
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

  // ---------- actions ----------
  const setKind = (kind: NoteKind) => change({ kind }, true);
  const addTag = () => {
    const t = tagDraft().trim().replace(/^#/, "").replace(/,/g, "");
    setTagDraft("");
    if (t && note() && !note()!.tags.includes(t)) change({ tags: [...note()!.tags, t] }, true);
  };
  /** Optional cover picture from a pasted link (any note, any kind). */
  const addCover = async () => {
    const cur = note()?.cover ?? "";
    const v = (await askText({ title: cur ? "Change cover" : "Add a cover", message: "Paste the image's link address (right-click an image on the web → Copy Image Address).", placeholder: "https://…", value: cur, ok: "Use this picture" }))?.trim();
    if (v === undefined || v === null) return;
    if (v && !/^https?:\/\//i.test(v) && v.includes("://")) return toast("Use a web address that starts with https://");
    change({ cover: v }, true);
  };
  const remove = async () => {
    const n = note();
    if (!n || !(await ask({ title: `Delete “${n.title}”?`, message: "The file moves to your vault's .commonplace/trash folder. Links to it will show as missing.", ok: "Delete", danger: true }))) return;
    try {
      dirty = false;
      await api.noteDelete(n.path);
      bump();
      openNote(undefined, filter());
      toast("Note moved to .commonplace/trash");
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
        {/* ---------- left: types, filters, folders ---------- */}
        <Show when={showSide("left")}>
        <div class="jcol jlist">
          <Show when={shown("types")}>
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
          </Show>
          <Show when={shown("find")}>
          <div class="jfind">
            <div class="jfind-q">
              <input class="input" placeholder={mode() === "meaning" ? "⌕ Describe an idea…" : "⌕ Search notes…"} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
              <Show when={ideas()?.state === "ready" || ideas()?.state === "indexing"}>
                <div class="seg jfind-mode">
                  <button class={mode() === "words" ? "on" : ""} title="Find these words" onClick={() => setMode("words")}>Words</button>
                  <button class={mode() === "meaning" ? "on" : ""} title="Find notes about this, in any words" onClick={() => setMode("meaning")}>Meaning</button>
                </div>
              </Show>
            </div>
            <div class="jfind-period" title="When the note was written">
              <For each={[["any", "Any time"], ["year", "Year"], ["month", "Month"], ["week", "Week"]] as const}>
                {([id, label]) => <button class={period() === id ? "on" : ""} onClick={() => pickPeriod(id)}>{label}</button>}
              </For>
            </div>
            <Show when={period() !== "any"}>
              <div class="jfind-step">
                <button class="icon-btn" title="Earlier" onClick={() => stepPeriod(-1)}><G c="‹" /></button>
                <span>{span().label}</span>
                <button class="icon-btn" title="Later" onClick={() => stepPeriod(1)}><G c="›" /></button>
              </div>
            </Show>
            <Show when={tagList()?.length}>
              <div class="jfind-tags">
                <For each={visibleTags()}>
                  {([t, n]) => <button class={`chip ${tagsOn().includes(t) ? "on" : ""}`} onClick={() => toggleTag(t)}>#{t}<Show when={n}><span class="faint"> {n}</span></Show></button>}
                </For>
                <Show when={tagList()!.length > 8}><button class="chip ghost" onClick={() => setAllTags(!allTags())}>{allTags() ? "fewer" : `+${tagList()!.length - 8} more`}</button></Show>
              </div>
            </Show>
          </div>
          </Show>
          <Show when={filtering()} fallback={
            <Show when={shown("folders")}>
              <div class={`nf-head ${dropOn() === "folder:" ? "drop" : ""}`} data-drop="folder:">
                <span>Folders</span>
                <button class="icon-btn" title="New folder" onClick={() => newFolder()}><FolderPlus size={15} /></button>
              </div>
              <For each={tree().folders}>{(t) => <FolderNode t={t} />}</For>
              <For each={tree().notes}>{(n) => <NoteRow n={n} />}</For>
              <Show when={!list()?.length}><div class="empty">{filter() === "inbox" ? "Inbox zero. Capture ideas with ⌘⇧N." : "No notes here yet."}</div></Show>
            </Show>
          }>
            <div class="jfind-count">
              <span>{found.loading ? "Searching…" : `${found()?.length ?? 0} ${found()?.length === 1 ? "note" : "notes"}`}</span>
              <button class="btn ghost sm" onClick={clearFilters}>Clear</button>
            </div>
            <For each={found()} fallback={<Show when={!found.loading}><div class="empty">No matches</div></Show>}>
              {(h) => (
                <div role="button" tabindex="0" class={`li ${h.path === note()?.path ? "on" : ""}`} onClick={() => openNote(h.path, filter())}>
                  <div class="d"><i class="kdot" style={{ background: kindColor(h.kind) }} />{dateWithYear(h.created)}
                    <Show when={h.seq}><span class="seq">{h.seq}</span></Show>
                  </div>
                  <div class="t">{h.locked && <span class="lk-badge"><Lock size={12} /></span>}{h.title}</div>
                  <div class="x">{h.locked ? <span class="faint">Locked</span> : h.excerpt ? hl(h.excerpt) : <span class="faint">Empty</span>}</div>
                </div>
              )}
            </For>
          </Show>
        </div>
        <Handle side="left" />
        </Show>

        {/* ---------- center: the note ---------- */}
        <Show when={overlay()}>
          <div class="editor-col ov-hold"><NotesHome onNew={() => newNote()} /></div>
          <div class="rp-back" onClick={closeNote} />
        </Show>
        <div class={`editor-col ${overlay() ? `ov ov-${openMode()}` : ""}`}>
          <Show when={note()} fallback={<NotesHome onNew={() => newNote()} />}>
            {(n) => (
              <div class="editor-inner">
                <div class="jdate">
                  <span class="kind-seg">
                    <Show when={n().kind === "login"}><button class="on" style={{ "--kc": kindColor("login") }} title={KIND_HELP.login}>Login</button></Show>
                    <For each={n().kind === "login" ? [] : (Object.keys(KIND_LABEL) as NoteKind[]).filter((k) => k !== "login")}>
                      {(k) => <button class={n().kind === k ? "on" : ""} style={{ "--kc": kindColor(k) }} onClick={() => setKind(k)} title={KIND_HELP[k]}>{KIND_LABEL[k]}</button>}
                    </For>
                  </span>
                  <Show when={n().seq}><span class="seq" title="Sequence number">{n().seq}</span></Show>
                  <button class="nf-chip" title="Move to another folder" onClick={(e) => moveMenu(e.clientX, e.clientY, n().path)}>
                    <Folder size={13} /> {folderOf(n().path).replace(/\//g, " / ") || "Top level"}
                  </button>
                  <ReadToggle class="spacer" />
                  <OpenModeSwitch />
                  <Show when={overlay()}><button class="icon-btn" title="Close (Esc)" onClick={closeNote}><G c="✕" /></button></Show>
                  <button class="icon-btn" title="More" onClick={(ev) => openMenu(ev, [
                    { label: "Continue this thought…", icon: "↳", action: continueThought },
                    { label: "Move to folder…", icon: "→", action: () => moveMenu(ev.clientX, ev.clientY, n().path) },
                    n().lock
                      ? (n().kind === "login" ? { label: "Logins stay locked", icon: "🔒", action: () => toast("Logins are always locked, so they can't hold a password in plain text.") } : { label: "Remove lock…", icon: "🔓", action: removeLock })
                      : { label: "Lock with the global password…", icon: "🔒", action: lockThis },
                    ...(n().lock === "solo" ? [{ label: "Change this note's password…", icon: "🔑", action: () => setChangingPw(true) }] : []),
                    ...(n().lock === "solo" && n().readable && lockInfo().bioAvailable
                      ? [n().bio
                        ? { label: "Turn off Touch ID for this note", icon: "☝", action: async () => { await api.noteBioDisable(n().path).catch(fail); load(n().path); } }
                        : { label: "Turn on Touch ID for this note", icon: "☝", action: async () => { try { await api.noteBioEnable(n().path); toast("Touch ID is on for this note. It asks for the password again after 48 hours or a restart."); } catch (e) { fail(e); } load(n().path); } }]
                      : []),
                    ...(!n().lock ? [{ label: "Lock with its own password…", icon: "🔑", action: lockSolo }] : []),
                    ...(lockInfo().unlocked || lockInfo().soloOpen > 0 ? [{ label: "Lock all notes now", icon: "🔒", action: lockNow }] : []),
                    { label: n().cover ? "Change cover…" : "Add cover…", icon: "🖼", action: addCover },
                    ...(n().cover ? [{ label: "Remove cover", icon: "✕", action: () => change({ cover: "" }, true) }] : []),
                    { label: "Copy link", icon: "⧉", action: () => navigator.clipboard.writeText(`[[${n().title}]]`) },
                    { label: "Show file in Finder", icon: "📁", action: () => api.reveal(n().path) },
                    { sep: true, label: "" },
                    { label: "Delete note", icon: "🗑", danger: true, action: remove },
                  ])}><G c="⋯" /></button>
                </div>
                <Show when={n().cover}>
                  <RecordCover field={COVER_FIELD} value={n().cover} onChange={(v) => change({ cover: v ?? "" }, true)} />
                </Show>
                <input
                  class="title-input"
                  readOnly={!!n().lock && !n().readable}
                  value={titleDraft()}
                  onInput={(e) => setTitleDraft(e.currentTarget.value)}
                  onBlur={commitTitle}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } if (e.key === "Escape") { setTitleDraft(n().title); e.currentTarget.blur(); } }}
                  placeholder="Title (one idea)"
                />
                <Show when={n().lock && !n().readable}><LockedNote note={n()} onUnlocked={() => load(n().path)} /></Show>
                <Show when={changingPw()}><ChangeSoloDialog path={n().path} onClose={() => setChangingPw(false)} /></Show>
                <Show when={!(n().lock && !n().readable)}>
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
                <Show when={readerOn()}>
                  <Reader value={login()?.rest ?? n().body} onFollow={followLink} onEdit={() => setReaderOn(false)} ref={(a) => (readerApi = a)} />
                </Show>
                <Show when={login()}><LoginForm value={login()!.fields} onChange={(fields) => change({ body: composeLogin(fields, login()!.rest) })} /></Show>
                <div style={{ display: readerOn() ? "none" : "block" }}>
                <Editor
                  toolbar
                  value={login()?.rest ?? n().body}
                  docKey={editorKey()}
                  onChange={(body) => change({ body: login() ? composeLogin(login()!.fields, body) : body })}
                  onFollow={followLink}
                  pageTitle={n().title}
                  ref={(a) => (editorApi = a)}
                  placeholder="Write one idea in your own words. Type [[ to link another note, a day, or a habit. Right-click a paragraph to copy a link to it; ![[Note]] on its own line shows a note inline."
                />
                </div>
                <div class="jfoot">
                  <span>{words()} words</span>
                  <span>{status()}</span>
                  <span class="faint" title="Permanent id">id {n().id}</span>
                  <a class="spacer" onClick={() => api.reveal(n().path)} title="Show in Finder">{n().path}</a>
                </div>
                </Show>
              </div>
            )}
          </Show>
        </div>

        {/* ---------- right: connections ---------- */}
        <Show when={showSide("right")}>
        <Handle side="right" />
        <div class="jcol jside">
          <Show when={note()} fallback={<div class="card" style={{ padding: "14px" }}><div class="card-h">Connections</div><div class="faint" style={{ "font-size": "12px" }}>Open a note to see what links to it, what mentions it, and its neighbourhood.</div></div>}>
            <Show when={shown("echoes")}>
            <div class="card">
              <div class="card-h"><G c="✦" /> Thought this before
                <Show when={ideas()?.state === "ready" && echoes()?.length}><span class="more">{echoes()!.length}</span></Show>
              </div>
              <Show when={ideas()?.state === "ready"} fallback={
                <Show when={ideas()?.enabled && ideas()?.state !== "error"} fallback={
                  <>
                    <div class="faint rel-intro">Finds other notes and journal days with the same idea, even in different words.</div>
                    <Show when={ideas()?.state === "error"}><div class="rel-err">{ideas()!.error}</div></Show>
                    <button class="btn sm" onClick={turnOnIdeas}>{ideas()?.state === "error" ? "Try again" : "Turn on"}</button>
                    <div class="faint rel-intro" style={{ "margin-top": "6px" }}>Downloads a 23 MB language model once. It runs on this Mac; your notes never leave it.</div>
                  </>
                }>
                  <div class="faint rel-intro">
                    {ideas()?.state === "loading" ? "Getting the language model ready…" : `Reading your notes and entries… ${ideas()?.done ?? 0} of ${ideas()?.total ?? 0}`}
                  </div>
                  <Show when={ideas()?.state === "indexing" && ideas()!.total}>
                    <div class="rel-bar"><i style={{ width: `${(100 * ideas()!.done) / ideas()!.total}%` }} /></div>
                  </Show>
                </Show>
              }>
                <For each={echoes()} fallback={<div class="faint rel-intro">{echoes.loading ? "Looking…" : "Nothing close yet. Write a little more, or this may be a new thought."}</div>}>
                  {(r) => (
                    <div role="button" tabindex="0" class="li rel" title={`Lines up with what you wrote here: “${r.now}”`}
                      onClick={() => (r.module === "journal" ? openJournal(r.date) : openNote(r.path))}>
                      <div class="d">{r.module === "journal" ? "Journal" : "Note"} — {dateWithYear(r.date)}
                        <Show when={note()!.created && r.date}> — {distance(r.date, note()!.created)}</Show>
                        <span class="rel-score">{closeness(r.score)}</span>
                      </div>
                      <Show when={r.title}><div class="t">{r.title}</div></Show>
                      <div class="x rel-then">“{r.then}”</div>
                    </div>
                  )}
                </For>
              </Show>
            </div>
            </Show>

            <Show when={shown("graph")}>
            <div class="card">
              <div class="card-h"><G c="◎" /> Local graph<span class="more">2 links deep</span></div>
              <Show when={graph()?.nodes.length && graph()!.nodes.length > 1} fallback={<div class="faint" style={{ "font-size": "12px" }}>No links yet</div>}>
                <LocalGraph graph={graph()!} center={note()!.path} onOpen={(p, m) => openAny(p, m)} />
                <div class="graph-legend"><For each={GRAPH_LEGEND}>{([k, l]) => <span><i style={{ background: kindColor(k) }} />{l}</span>}</For></div>
              </Show>
            </div>
            </Show>

            <Show when={shown("mentions")}>
            <div class="card">
              <div class="card-h"><G c="↙" /> Linked mentions<span class="more">{backlinks()?.length ?? 0}</span></div>
              <For each={backlinks()} fallback={<div class="faint" style={{ "font-size": "12px" }}>Nothing links here yet.</div>}>
                {(b) => (
                  <div role="button" tabindex="0" class="li" onClick={() => openAny(b.path, b.module, b.title)}>
                    <div class="d"><i class="kdot" style={{ background: kindColor(b.module === "note" ? "permanent" : b.module) }} />{b.module === "journal" ? `Journal — ${b.date}` : b.module}</div>
                    <div class="t">{b.title || b.date}</div>
                    <div class="x">{b.snippet}</div>
                  </div>
                )}
              </For>
            </div>
            </Show>

            <Show when={shown("unlinked") && unlinked()?.length}>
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

            <Show when={shown("related") && related()?.length}>
              <div class="card">
                <div class="card-h"><G c="⌁" /> Related<span class="more">shared words, not linked yet</span></div>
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

            <Show when={shown("sequence")}>
            <div class="card">
              <div class="card-h"><G c="↳" /> Sequence</div>
              <Show when={sequence()?.parent}>
                {(p) => <div role="button" tabindex="0" class="li" onClick={() => openNote(p().path)}><div class="d">Continues <span class="seq">{p().seq}</span></div><div class="t">{p().title}</div></div>}
              </Show>
              <For each={sequence()?.children}>
                {(c) => <div role="button" tabindex="0" class="li" onClick={() => openNote(c.path)}><div class="d">Continued by <span class="seq">{c.seq}</span></div><div class="t">{c.title}</div></div>}
              </For>
              <button class="btn sm" onClick={continueThought}><G c="↳" /> Continue this thought</button>
            </div>
            </Show>

            <Show when={shown("templates")}>
            <div class="card">
              <div class="card-h">
                <G c="☰" /> Templates
                <span class="more">
                  <button class="icon-btn" title="Show the Templates folder in Finder" onClick={() => api.reveal("Templates")}><G c="📁" /></button>
                  <button class="icon-btn" title="New template" onClick={() => setEditing({ name: null, isDefault: false })}><G c="＋" /></button>
                </span>
              </div>
              <For each={templates()}>
                {(t) => (
                  <div class="tpl-row" onContextMenu={(ev) => templateMenu(ev, t)}>
                    <button class="tpl" onClick={() => applyTemplate(t.name)} title={t.path ? `Add "${t.name}" to this note` : "Empty the note"}>
                      <span class="tpl-ic">{t.path ? t.icon || "—" : "▢"}</span>
                      <span class="tpl-nm">{t.name}</span>
                      <Show when={t.isDefault}><span class="tpl-def">new notes</span></Show>
                    </button>
                    <button class="icon-btn tpl-more" title="More" onClick={(ev) => templateMenu(ev, t)}><G c="⋯" /></button>
                  </div>
                )}
              </For>
            </div>
            </Show>
          </Show>
        </div>
        </Show>
      </div>
      <Show when={editing()}>{(ed) => <TemplateEditor target="note" name={ed().name} isDefault={ed().isDefault} onClose={() => setEditing(null)} />}</Show>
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
        <div><b>1 — Capture</b>Press <kbd>⌘⇧N</kbd> anywhere to drop a thought in the Inbox.</div>
        <div><b>2 — Process</b>Turn inbox items into permanent notes, or delete them.</div>
        <div><b>3 — Connect</b>Type <kbd>[[</kbd> to link notes, journal days and habits.</div>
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
