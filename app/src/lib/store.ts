import { toast as sonner } from "solid-sonner";
import { sfx } from "./sound";
// App-wide state: vault, routing, theme, toasts, and a data version that
// every view watches so it refetches after changes (ours or external edits).
import { createSignal } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, type VaultInfo } from "./api";
import { today } from "./dates";

export type View = "home" | "journal" | "notes" | "habits" | "collection" | "calendar" | "settings";
export interface Route { view: View; date?: string; habit?: string; note?: string; filter?: string; module?: string; record?: string; viewId?: string; anchor?: string }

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
export const openJournal = (date = today(), anchor?: string) => go("journal", { date, anchor });
export const openHabit = (habit?: string) => go("habits", { habit });
export const openNote = (note?: string, filter?: string, anchor?: string) => go("notes", { note, filter, anchor });
export const [captureOpen, setCaptureOpen] = createSignal(false);
/** "Log media": search any book, film, show, anime, manga, game or album and add it to a tracker. */
export const [logMediaOpen, setLogMediaOpen] = createSignal(false);
/** Open the calendar on a date. */
export const openCalendar = (date?: string) => go("calendar", { date });
/** Open a collection, optionally with one record's panel open. */
export const openCollection = (module: string, record?: string, viewId?: string) => go("collection", { module, record, viewId });
/** Open the collection builder: "__new" for a new collection. */
export const [builderFor, setBuilderFor] = createSignal<string | null>(null);

// ---------- toasts ----------
// Sonner (solid-sonner, MIT): stacked, swipe-to-dismiss, optional action button
export type ToastKind = "info" | "error" | "success";
export const toast = (text: string, kind: ToastKind = "info", action?: { label: string; onClick: () => void }) => {
  const opts = { action, duration: kind === "error" ? 6000 : 3000 };
  if (kind === "error") { sonner.error(text, opts); sfx("error"); }
  else if (kind === "success") sonner.success(text, opts);
  else sonner(text, opts);
};
export const fail = (e: unknown) => toast(String(e), "error");

// ---------- theme ----------
export type ThemePref = "light" | "dark" | "system";
const mq = window.matchMedia("(prefers-color-scheme: light)");
export const [themePref, setThemePrefSignal] = createSignal<ThemePref>(
  (localStorage.getItem("ltms-theme") as ThemePref) || "system",
);
/** Themes ("skins"). Some have a fixed light or dark look; the others follow Light / Auto / Dark. */
export type Skin = "default" | "minimal" | "paper" | "xp" | "aqua" | "tile" | "terminal";
export const SKINS: { id: Skin; name: string; desc: string; scheme?: "light" | "dark" }[] = [
  { id: "default", name: "Commonplace", desc: "Neutral, with teal and pink for your data" },
  { id: "minimal", name: "Minimal", desc: "Hairlines, no boxes, lots of space" },
  { id: "paper", name: "Paper", desc: "Cream notebook with ruled lines", scheme: "light" },
  { id: "xp", name: "Windows XP", desc: "Luna blue, beige, glossy buttons", scheme: "light" },
  { id: "aqua", name: "Aqua", desc: "Early Mac OS X: pinstripes and gel", scheme: "light" },
  { id: "tile", name: "Tile", desc: "Flat colour squares, bold type", scheme: "dark" },
  { id: "terminal", name: "Terminal", desc: "Phosphor green on black", scheme: "dark" },
];
export const [skin, setSkinSignal] = createSignal<Skin>((localStorage.getItem("ltms-skin") as Skin) || "default");
export const skinScheme = () => SKINS.find((s) => s.id === skin())?.scheme;
/** Typefaces for the Commonplace theme. All ship with macOS, so nothing is downloaded. */
export const FONTS: { id: string; name: string; desc: string; stack: string }[] = [
  { id: "georgia", name: "Georgia", desc: "Classic serif, easy on screens", stack: 'Georgia, "Times New Roman", serif' },
  { id: "newyork", name: "New York", desc: "Apple's own serif", stack: 'ui-serif, "New York", Georgia, serif' },
  { id: "charter", name: "Charter", desc: "Sturdy book serif", stack: 'Charter, "Bitstream Charter", Georgia, serif' },
  { id: "iowan", name: "Iowan Old Style", desc: "Warm, like a printed book", stack: '"Iowan Old Style", Palatino, Georgia, serif' },
  { id: "palatino", name: "Palatino", desc: "Calligraphic, elegant", stack: 'Palatino, "Palatino Linotype", Georgia, serif' },
  { id: "baskerville", name: "Baskerville", desc: "Sharp, high-contrast serif", stack: 'Baskerville, "Baskerville Old Face", Georgia, serif' },
  { id: "times", name: "Times New Roman", desc: "Newspaper serif", stack: '"Times New Roman", Times, serif' },
  { id: "system", name: "San Francisco", desc: "The Mac's own sans-serif", stack: 'system-ui, -apple-system, "Helvetica Neue", sans-serif' },
  { id: "avenir", name: "Avenir Next", desc: "Round, friendly sans", stack: '"Avenir Next", Avenir, system-ui, sans-serif' },
  { id: "helvetica", name: "Helvetica Neue", desc: "Neutral Swiss sans", stack: '"Helvetica Neue", Helvetica, Arial, sans-serif' },
  { id: "optima", name: "Optima", desc: "Flared, between serif and sans", stack: 'Optima, Candara, system-ui, sans-serif' },
  { id: "mono", name: "SF Mono", desc: "Typewriter-like monospace", stack: 'ui-monospace, "SF Mono", Menlo, monospace' },
];
export const [font, setFontSignal] = createSignal<string>(localStorage.getItem("ltms-font") || "georgia");
export const setFont = (id: string) => {
  localStorage.setItem("ltms-font", id);
  setFontSignal(id);
  applyTheme();
};
export const applyTheme = (pref: ThemePref = themePref()) => {
  const fixed = skinScheme();
  const light = fixed ? fixed === "light" : pref === "light" || (pref === "system" && mq.matches);
  document.documentElement.dataset.theme = light ? "light" : "dark";
  document.documentElement.dataset.skin = skin();
  // the chosen typeface applies to the Commonplace theme; other themes keep their own
  const f = FONTS.find((x) => x.id === font());
  const st = document.documentElement.style;
  if (skin() === "default" && f && f.id !== "georgia") { st.setProperty("--sans", f.stack); st.setProperty("--serif", f.stack); }
  else { st.removeProperty("--sans"); st.removeProperty("--serif"); }
  // keep the native title bar in step (null = follow macOS)
  getCurrentWindow().setTheme(fixed ?? (pref === "system" ? null : pref)).catch(() => {});
};
export const setThemePref = (pref: ThemePref) => {
  localStorage.setItem("ltms-theme", pref);
  setThemePrefSignal(pref);
  applyTheme(pref);
};
export const setSkin = (s: Skin) => {
  localStorage.setItem("ltms-skin", s);
  setSkinSignal(s);
  applyTheme();
};
mq.addEventListener("change", () => themePref() === "system" && applyTheme());

// ---------- links ----------
/** Follow a [[wikilink]]: dates open the journal, habits open Habits. */
export const followLink = async (target: string) => {
  try {
    // "Note#^block" / "Note#Heading": open the page, then jump to that part
    const [base, part] = target.split("#");
    const anchor = part?.trim() || undefined;
    const t = await api.resolveLink(base);
    if (!t) {
      // Zettelkasten flow: following a link to a missing page creates it
      const { ask } = await import("../components/Dialog");
      if (!(await ask({ title: `Create “${base}”?`, message: "There's no page with that name yet. Create it as a new note?", ok: "Create note" }))) return;
      const n = await api.noteCreate(base, "permanent");
      bump();
      return openNote(n.path);
    }
    if (t.module === "journal") openJournal(t.key, anchor);
    else if (t.module === "habit") openHabit(t.key);
    else if (t.module === "note" && t.path) openNote(t.path, undefined, anchor);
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

// ---------- sidebar: kept open, kept collapsed, or opens when the pointer comes near ----------
export type SideMode = "open" | "collapsed" | "auto";
export const SIDE_MODES: { id: SideMode; label: string }[] = [
  { id: "open", label: "Keep open" },
  { id: "collapsed", label: "Keep collapsed" },
  { id: "auto", label: "Open on hover" },
];
const sideSaved = localStorage.getItem("ltms-side") as SideMode | null;
export const [sideMode, setSideModeSignal] = createSignal<SideMode>(sideSaved && ["open", "collapsed", "auto"].includes(sideSaved) ? sideSaved : "open");
export const setSideMode = (m: SideMode) => { setSideModeSignal(m); localStorage.setItem("ltms-side", m); };
/** The formatting bar above the editor in Journal, Notes and collection pages. */
export const [showToolbar, setShowToolbarSignal] = createSignal(localStorage.getItem("ltms-toolbar") !== "off");
export const setShowToolbar = (on: boolean) => { setShowToolbarSignal(on); localStorage.setItem("ltms-toolbar", on ? "on" : "off"); };

/** Reader view: notes and journal pages shown as clean, rendered text instead of the editor. */
export const [readerOn, setReaderOnSignal] = createSignal(localStorage.getItem("ltms-reader") === "on");
export const setReaderOn = (on: boolean) => { setReaderOnSignal(on); localStorage.setItem("ltms-reader", on ? "on" : "off"); };
export type ReaderSize = "sm" | "md" | "lg";
const rs = localStorage.getItem("ltms-reader-size");
export const [readerSize, setReaderSizeSignal] = createSignal<ReaderSize>(rs === "sm" || rs === "lg" ? rs : "md");
export const setReaderSize = (s: ReaderSize) => { setReaderSizeSignal(s); localStorage.setItem("ltms-reader-size", s); };
