// What the Notes page is made of: note types and their help, the filters, the side panels,
// creating a note, and the folder helpers. Nothing here draws anything.
import { api, type Field, type NoteKind } from "../../lib/api";
import { bump, fail, openNote } from "../../lib/store";
import { persistedSet } from "../../lib/persisted";
import { makeLayout } from "../../components/Layout";

export const KIND_LABEL: Record<NoteKind, string> = { fleeting: "Fleeting", literature: "Literature", permanent: "Permanent", moc: "Map of content", login: "Login" };
export const KIND_HELP: Record<NoteKind, string> = {
  fleeting: "A quick capture. Process it later into a permanent note, or delete it.",
  literature: "Notes on a source, in your own words. Add the source below.",
  permanent: "One idea, in your own words, linked to related ideas.",
  moc: "A map: an index note that links and orders the notes on a topic.",
  login: "A saved login: website, username, password and one-time code. Always locked.",
};
export const FILTERS: { key: string; label: string; kind?: NoteKind }[] = [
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
export const layout = makeLayout("notes", WIDGETS, { left: 260, right: 280 });

/** Create a note and open it. It starts from `template`, or from the one set
 *  for new notes (Blank unless you picked another). */
export const COVER_FIELD = { key: "cover", name: "cover", type: "url" } as Field;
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
export const folderName = (f: string) => f.split("/").pop() || "Notes";

// which folders are folded shut (open is the default), kept between launches
export const [closed, saveClosed] = persistedSet("cp-notes-closed");
export const toggleFolder = (f: string) => { const s = new Set(closed()); s.has(f) ? s.delete(f) : s.add(f); saveClosed(s); };
export const openFolder = (f: string) => {
  // open f and every folder above it
  const s = new Set(closed());
  let changed = false;
  for (let p = f; p; p = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "") if (s.delete(p)) changed = true;
  if (changed) saveClosed(s);
};
