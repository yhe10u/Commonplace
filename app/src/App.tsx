import { quit } from "./lib/quit";
import { createSignal, lazy, Match, onCleanup, onMount, Show, Switch, type JSX } from "solid-js";
import { Motion } from "solid-motionone";
import { api } from "./lib/api";
import type { View } from "./lib/store";
import {
  applyTheme, commitFocused, mayLeave, builderFor, captureOpen, fail, logMediaOpen, setLogMediaOpen, go, openJournal, setCaptureOpen, paletteOpen, route, setConfig, setPaletteOpen, setSideMode, setVault, sideMode, startWatching, vault, readerOn, setReaderOn,
} from "./lib/store";
import Sidebar from "./components/Sidebar";
import Palette from "./components/Palette";
import { ContextMenuHost, Toasts } from "./components/ui";
import { PrivateEditorHost } from "./components/PrivateBlock";
import { HabitInputHost } from "./components/HabitInput";
import Welcome from "./views/Welcome";
import Home from "./views/Home";
import Capture from "./components/Capture";
import LogMedia from "./components/LogMedia";
import { DialogHost } from "./components/Dialog";
import { refreshIconPacks } from "./components/Icon";
import { createEffect, on } from "solid-js";

// Less-used screens load on demand to keep startup light.
const Journal = lazy(() => import("./views/Journal"));
import { LockHost, refreshLock, useAutoLock } from "./components/LockUI";
const Notes = lazy(() => import("./views/Notes"));
const Collection = lazy(() => import("./views/Collection"));
const Builder = lazy(() => import("./views/Builder"));
const CalendarView = lazy(() => import("./views/Calendar"));
const Habits = lazy(() => import("./views/Habits"));
const Settings = lazy(() => import("./views/Settings"));

export default function App() {
  const [ready, setReady] = createSignal(false);
  const [defaultPath, setDefaultPath] = createSignal("");

  createEffect(() => { if (vault()) refreshIconPacks(); });
  onMount(async () => {
    applyTheme();
    try {
      const info = await api.init();
      setConfig(info.config);
      setDefaultPath(info.defaultVaultPath);
      setVault(info.vault);
      // say why, instead of showing the start screen as if the vault were gone
      if (info.vaultError) fail(info.vaultError);
    } catch (e) {
      fail(e);
    }
    setReady(true);
    const unlisten = await startWatching();
    onCleanup(unlisten);
    // menu-bar commands (e.g. "Today's journal")
    const { listen } = await import("@tauri-apps/api/event");
    const un2 = await listen<{ view: string }>("navigate", (e) => (e.payload.view === "journal" ? openJournal() : go(e.payload.view as View)));
    onCleanup(un2);
    // the window's close button closes the vault and shows the start screen.
    // Leaving the pages makes them save what's unsaved; the vault closes after.
    const un3 = await listen("close-vault", async () => {
      commitFocused();
      if (!(await mayLeave())) return;
      setPaletteOpen(false);
      setCaptureOpen(false);
      setVault(null);
      await new Promise((r) => setTimeout(r, 400));
      try { await api.vaultClose(); } catch { /* already closed */ }
      go("home");
    });
    onCleanup(un3);
    const un4 = await listen("quit-requested", () => void quit());
    onCleanup(un4);
  });

  useAutoLock();
  createEffect(on(vault, () => refreshLock()));
  const onKey = (e: KeyboardEvent) => {
    // Enter/Space activates custom role="button" elements (rows, tiles, cells)
    const el = e.target as HTMLElement;
    if ((e.key === "Enter" || e.key === " ") && el?.getAttribute?.("role") === "button" && el.tagName !== "BUTTON") {
      e.preventDefault();
      el.click();
      return;
    }
    if (!vault() || !e.metaKey) return;
    const k = e.key.toLowerCase();
    if (e.altKey && e.code === "KeyR") { e.preventDefault(); setReaderOn(!readerOn()); return; }
    if (k === "k") { e.preventDefault(); setPaletteOpen(!paletteOpen()); }
    else if (k === "j") { e.preventDefault(); openJournal(); }
    else if (k === "\\") { e.preventDefault(); setSideMode(sideMode() === "open" ? "collapsed" : "open"); }
    else if (k === ",") { e.preventDefault(); go("settings"); }
    else if (k === "l") { e.preventDefault(); setLogMediaOpen(true); }
    else if (k === "n" && e.shiftKey) { e.preventDefault(); setCaptureOpen(true); }
    else if (k === "n") { e.preventDefault(); import("./views/Notes").then((m) => m.newNote()); }
    else if (k === "1") { e.preventDefault(); go("home"); }
    else if (k === "2") { e.preventDefault(); openJournal(); }
    else if (k === "3") { e.preventDefault(); go("notes"); }
    else if (k === "4") { e.preventDefault(); go("habits"); }
    else if (k === "5") { e.preventDefault(); go("calendar"); }
  };
  onMount(() => window.addEventListener("keydown", onKey));
  // scrollbars: visible while scrolling, fade out a second after scrolling stops
  const sbTimers = new WeakMap<Element, number>();
  const onScroll = (e: Event) => {
    const el = e.target instanceof Element ? e.target : document.scrollingElement;
    if (!el) return;
    el.classList.remove("sb-off");
    el.classList.add("sb-on");
    clearTimeout(sbTimers.get(el));
    sbTimers.set(el, window.setTimeout(() => { el.classList.remove("sb-on"); el.classList.add("sb-off"); }, 1000));
  };
  onMount(() => document.addEventListener("scroll", onScroll, { capture: true, passive: true }));
  onCleanup(() => document.removeEventListener("scroll", onScroll, { capture: true }));
  onCleanup(() => window.removeEventListener("keydown", onKey));

  return (
    <>
      <div class="drag" data-tauri-drag-region />
      <Show when={ready()}>
        <Show when={vault()} fallback={<Welcome defaultPath={defaultPath()} />}>
          <LockHost />
          <PrivateEditorHost />
          <div class={`app ${sideMode() === "open" ? "" : "side-mini"}`}>
            <Sidebar />
            <main>
                {/* no <Suspense> here: refetching data must never unmount the page (it steals focus) */}
                <Switch>
                  <Match when={route().view === "home"}><Fade><Home /></Fade></Match>
                  <Match when={route().view === "journal"}><Fade><Journal /></Fade></Match>
                  <Match when={route().view === "notes"}><Fade><Notes /></Fade></Match>
                  <Match when={route().view === "habits"}><Fade><Habits /></Fade></Match>
                  <Match when={route().view === "collection"}><Fade><Collection /></Fade></Match>
                  <Match when={route().view === "calendar"}><Fade><CalendarView /></Fade></Match>
                  <Match when={route().view === "settings"}><Fade><Settings /></Fade></Match>
                </Switch>
            </main>
          </div>
          <Show when={paletteOpen()}><Palette /></Show>
          <Show when={captureOpen()}><Capture /></Show>
          <Show when={logMediaOpen()}><LogMedia onClose={() => setLogMediaOpen(false)} /></Show>
          <Show when={builderFor()}>{(id) => <Builder id={id()} />}</Show>
        </Show>
      </Show>
      <ContextMenuHost />
      <HabitInputHost />
      <DialogHost />
      <Toasts />
    </>
  );
}

/** Views fade in when you switch to them (solid-motionone, MIT). Opacity only: a
 *  transform would break the fixed-position panels inside views. */
function Fade(p: { children: JSX.Element }) {
  return (
    <Motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.18, easing: "ease-out" }}>
      {p.children}
    </Motion.div>
  );
}
