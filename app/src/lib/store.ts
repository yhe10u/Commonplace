// App-wide state: vault, routing, theme, toasts, and a data version that
// every view watches so it refetches after changes (ours or external edits).
import { createSignal } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, type VaultInfo } from "./api";
import { today } from "./dates";

export type View = "home" | "journal" | "notes" | "habits" | "collection" | "calendar" | "settings";
export interface Route { view: View; date?: string; habit?: string; note?: string; filter?: string; module?: string; record?: string; viewId?: string }

export const [vault, setVault] = createSignal<VaultInfo | null>(null);
export const [config, setConfig] = createSignal<Record<string, any>>({});
export const [route, setRoute] = createSignal<Route>({ view: "home" });
export const [paletteOpen, setPaletteOpen] = createSignal(false);

/** Bumped on any data change; resources key off it. */
export const [dataVersion, setDataVersion] = createSignal(0);
export const bump = () => setDataVersion((v) => v + 1);
/** Paths changed outside the app, from the file watcher. */
export const [externalChange, setExternalChange] = createSignal<{ paths: string[]; at: number }>({ paths: [], at: 0 });

export const go = (view: View, extra: Partial<Route> = {}) => setRoute({ view, ...extra });
export const openJournal = (date = today()) => go("journal", { date });
export const openHabit = (habit?: string) => go("habits", { habit });
export const openNote = (note?: string, filter?: string) => go("notes", { note, filter });
export const [captureOpen, setCaptureOpen] = createSignal(false);
/** Open the calendar on a date. */
export const openCalendar = (date?: string) => go("calendar", { date });
/** Open a collection, optionally with one record's panel open. */
export const openCollection = (module: string, record?: string, viewId?: string) => go("collection", { module, record, viewId });
/** Open the collection builder: "__new" for a new collection. */
export const [builderFor, setBuilderFor] = createSignal<string | null>(null);

// ---------- toasts ----------
export interface Toast { id: number; text: string; kind: "info" | "error" }
export const [toasts, setToasts] = createSignal<Toast[]>([]);
let toastId = 0;
export const toast = (text: string, kind: Toast["kind"] = "info") => {
  const id = ++toastId;
  setToasts((t) => [...t, { id, text, kind }]);
  setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6000 : 3000);
};
export const fail = (e: unknown) => toast(String(e), "error");

// ---------- theme ----------
export type ThemePref = "light" | "dark" | "system";
const mq = window.matchMedia("(prefers-color-scheme: light)");
export const [themePref, setThemePrefSignal] = createSignal<ThemePref>(
  (localStorage.getItem("ltms-theme") as ThemePref) || "system",
);
export const applyTheme = (pref: ThemePref = themePref()) => {
  const light = pref === "light" || (pref === "system" && mq.matches);
  document.documentElement.dataset.theme = light ? "light" : "dark";
  // keep the native title bar in step (null = follow macOS)
  getCurrentWindow().setTheme(pref === "system" ? null : pref).catch(() => {});
};
export const setThemePref = (pref: ThemePref) => {
  localStorage.setItem("ltms-theme", pref);
  setThemePrefSignal(pref);
  applyTheme(pref);
};
mq.addEventListener("change", () => themePref() === "system" && applyTheme());

// ---------- links ----------
/** Follow a [[wikilink]]: dates open the journal, habits open Habits. */
export const followLink = async (target: string) => {
  try {
    const t = await api.resolveLink(target);
    if (!t) {
      // Zettelkasten flow: following a link to a missing page creates it
      const { ask } = await import("../components/Dialog");
      if (!(await ask({ title: `Create “${target}”?`, message: "There's no page with that name yet. Create it as a new note?", ok: "Create note" }))) return;
      const n = await api.noteCreate(target, "permanent");
      bump();
      return openNote(n.path);
    }
    if (t.module === "journal") openJournal(t.key);
    else if (t.module === "habit") openHabit(t.key);
    else if (t.module === "note" && t.path) openNote(t.path);
    else if (t.module.startsWith("record:") && t.path) openCollection(t.module.slice(7), t.path);
    else if (t.path) api.reveal(t.path);
  } catch (e) {
    fail(e);
  }
};

export const startWatching = () =>
  listen<{ paths: string[]; modules: string[] }>("vault-changed", (e) => {
    setExternalChange({ paths: e.payload.paths, at: Date.now() });
    bump();
  });
