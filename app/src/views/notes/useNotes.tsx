// The Notes page's state: the open note (load, save, lock, rename), the list and its counts,
// templates, and the actions on a note. The filters, connections and folders come from their own files.
import { createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount } from "solid-js";
import { api, type Note, type NoteKind, type Template } from "../../lib/api";
import { bump, dataVersion, externalChange, fail, followLink, openJournal, openHabit, openNote, route, setRoute, toast } from "../../lib/store";
import { type ReaderApi } from "../../components/Reader";
import { readerOn } from "../../lib/store";
import { openMenu } from "../../components/ui";
import { ask, askText } from "../../components/Dialog";
import { useOverlay } from "../../lib/openMode";
import { emptyLogin, parseLogin } from "../../lib/logins";
import { ensureUnlocked, hideTitles, lockInfo, requestSoloLock } from "../../components/LockUI";
import { FILTERS, layout, newNote } from "./model";
import { useNoteFilters } from "./useNoteFilters";
import { useConnections } from "./useConnections";
import { useFolders } from "./useFolders";

export function useNotes() {
  const filter = () => route().filter ?? "all";
  const { shown, showSide, wrap, Handle, Menu } = layout;
  const [note, setNote] = createSignal<Note | null>(null);
  const [titleDraft, setTitleDraft] = createSignal("");
  const [editorKey, setEditorKey] = createSignal("");
  const [status, setStatus] = createSignal("");
  const [tagDraft, setTagDraft] = createSignal("");
  let dirty = false;
  let timer: number | undefined;
  const refs: { editor?: { insert: (t: string) => void; reveal: (a: string) => boolean }; reader?: ReaderApi } = {};
  const reveal = (a: string) => (readerOn() ? refs.reader?.reveal(a) : refs.editor?.reveal(a));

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
  const closeNote = async () => { await flush(); setRoute({ ...route(), note: undefined }); };
  // in a popup or full screen the list is out of reach, so the header steps to the neighbouring note
  const at = () => (list() ?? []).findIndex((x) => x.path === note()?.path);
  const hasStep = (d: number) => at() >= 0 && !!(list() ?? [])[at() + d];
  const step = (d: number) => { const t = (list() ?? [])[at() + d]; if (t) openNote(t.path, filter()); };
  const overlay = useOverlay(() => !!note(), closeNote);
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
    if (dirty) return toast("This note changed on disk. Your unsaved edits were kept, and the other version is saved in the vault's history (.commonplace/history).");
    load(n.path);
  }, { defer: true }));

  // ---------- data ----------
  const kindFilter = () => FILTERS.find((f) => f.key === filter())?.kind;
  const [list] = createResource(() => [filter(), dataVersion()] as const, () => api.notes(kindFilter()));
  const [counts] = createResource(dataVersion, () => api.noteCounts());

  const f = useNoteFilters(note, kindFilter);
  const c = useConnections(note);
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
        refs.editor?.insert(`\n${body}`);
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
  const isLogin = () => note()?.kind === "login" && note()?.readable;
  const login = createMemo(() => (isLogin() ? parseLogin(note()!.body) : null));
  const words = createMemo(() => ((login()?.rest ?? note()?.body ?? "").match(/[\p{L}\p{N}]+/gu) ?? []).length);
  const fo = useFolders({ note, setNote, flush, list, filter, kindFilter });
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
  return { ...f, ...c, ...fo, filter, note, setNote, titleDraft, setTitleDraft, editorKey, setEditorKey, status, setStatus, tagDraft, setTagDraft, refs, reveal, flush, change, load, beforeLock, changingPw, setChangingPw, overlay, closeNote, hasStep, step, lockThis, lockSolo, removeLock, commitTitle, kindFilter, list, counts, templates, editing, setEditing, applyTemplate, templateMenu, newLogin, newMenu, isLogin, login, words, setKind, addTag, addCover, remove, continueThought, linkMention, openAny, onKey, hl, shown, showSide, wrap, Handle, Menu };
}

export type NotesState = ReturnType<typeof useNotes>;
