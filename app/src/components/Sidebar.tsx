import { createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { PanelLeft, PanelLeftClose, PanelLeftDashed } from "lucide-solid";
import { openMenu } from "./ui";
import { api } from "../lib/api";
import { today } from "../lib/dates";
import { dataVersion, go, openJournal, route, openCollection, setBuilderFor, setCaptureOpen, setPaletteOpen, setThemePref, setSideMode, SIDE_MODES, sideMode, skinScheme, themePref, vault, type View } from "../lib/store";
import { G } from "../components/Icon";

const soon: [string, string, string][] = [];

export default function Sidebar() {
  const [counts] = createResource(dataVersion, async () => {
    const [j, h, n] = await Promise.all([api.journalStats(today()), api.habitSummary(today()), api.noteCounts()]);
    return { entries: j.entries, habits: `${h.todayDone}/${h.todayDue}`, notes: n.total, inbox: n.byKind.fleeting ?? 0 };
  });
  const [modules] = createResource(dataVersion, () => api.modules());
  const item = (view: View, icon: string, label: string, count?: () => string | number | undefined) => (
    <a class={route().view === view ? "on" : ""} title={mini() ? label : undefined} onClick={() => (view === "journal" ? openJournal() : go(view))}>
      <span class="ic"><G c={icon} /></span><span class="lbl">{label}</span>
      <Show when={count?.() !== undefined}><span class="cnt">{count!()}</span></Show>
    </a>
  );
  // "auto": the rail opens over the page when the pointer reaches the left
  // edge or the rail, and closes once the pointer moves well away from it
  const [peek, setPeek] = createSignal(false);
  const mini = () => sideMode() !== "open" && !peek();
  let closeTimer: number | undefined;
  const onMove = (e: MouseEvent) => {
    if (sideMode() !== "auto") return;
    if (e.clientX <= 10) { clearTimeout(closeTimer); setPeek(true); }
    else if (peek() && e.clientX > 290) {
      clearTimeout(closeTimer);
      closeTimer = window.setTimeout(() => setPeek(false), 180);
    } else if (peek()) clearTimeout(closeTimer);
  };
  const onLeaveWindow = (e: MouseEvent) => { if (!e.relatedTarget && e.clientX > 290) setPeek(false); };
  onMount(() => { window.addEventListener("mousemove", onMove); document.addEventListener("mouseout", onLeaveWindow); });
  onCleanup(() => { window.removeEventListener("mousemove", onMove); document.removeEventListener("mouseout", onLeaveWindow); clearTimeout(closeTimer); });
  const modeIcon = () => (sideMode() === "open" ? PanelLeftClose : sideMode() === "auto" ? PanelLeftDashed : PanelLeft);
  const modeMenu = (e: MouseEvent) => openMenu(e, SIDE_MODES.map((m) => ({ label: m.label, icon: sideMode() === m.id ? "✓" : "", action: () => { setSideMode(m.id); setPeek(false); } })));

  return (
    <aside class={`side ${mini() ? "mini" : ""} ${sideMode() !== "open" && peek() ? "peek" : ""}`}
      onMouseEnter={() => { if (sideMode() === "auto") { clearTimeout(closeTimer); setPeek(true); } }}>
      <div class="vault-row">
        <div class="vault-badge" title={vault()?.path}>
          <b>{(vault()?.name ?? "L")[0].toUpperCase()}</b>
          <div><div class="nm">{vault()?.name}</div><small>Local vault</small></div>
        </div>
        <button class="icon-btn side-mode" title={`Sidebar: ${SIDE_MODES.find((m) => m.id === sideMode())?.label} (⌘\\ to open or collapse)`} onClick={modeMenu}>
          {(() => { const I = modeIcon(); return <I size={15} stroke-width={1.75} />; })()}
        </button>
      </div>
      <button class="search-btn" title={mini() ? "Search or run… (⌘K)" : undefined} onClick={() => setPaletteOpen(true)}><G c="⌕" /> <span>Search or run…</span><kbd>⌘K</kbd></button>
      <nav class="nav">
        {item("home", "⌂", "Home")}
        {item("journal", "✎", "Journal", () => counts()?.entries)}
        {item("notes", "◇", "Notes", () => counts()?.notes)}
        <Show when={counts()?.inbox}>
          <a class={route().view === "notes" && route().filter === "inbox" ? "on" : ""} style={{ "padding-left": "34px", "font-size": "12.5px" }} data-sub="1" onClick={() => go("notes", { filter: "inbox" })}>
            <G c="📥" /> Inbox<span class="cnt">{counts()?.inbox}</span>
          </a>
        </Show>
        {item("habits", "◉", "Habits", () => counts()?.habits)}
        {item("calendar", "▦", "Calendar")}
        <div class="nav-h row" style={{ "padding-right": "4px" }}>Collections<button class="icon-btn spacer" style={{ width: "20px", height: "20px" }} title="New collection" onClick={() => setBuilderFor("__new")}><G c="＋" /></button></div>
        <For each={modules()}>
          {(m) => (
            <a class={route().view === "collection" && route().module === m.id ? "on" : ""} onClick={() => openCollection(m.id)}
              title={mini() ? m.name : undefined}
              onContextMenu={(e) => openMenu(e, [{ label: "Edit collection…", icon: "⚙", action: () => setBuilderFor(m.id) }])}>
              <span class="ic">{m.icon}</span><span class="lbl">{m.name}</span><span class="cnt">{m.count ?? 0}</span>
            </a>
          )}
        </For>
        <Show when={!modules()?.length}>
          <a onClick={() => setBuilderFor("__new")} class="faint"><span class="ic"><G c="＋" /></span><span class="lbl">New collection</span></a>
        </Show>
        <Show when={soon.length}><div class="nav-h">Coming up</div></Show>
        <For each={soon}>
          {([ic, label, when]) => (
            <a class="off" title={when === "next" ? "Next build" : "A later phase"}>
              <span class="ic">{ic}</span>{label}<span class="soon">{when}</span>
            </a>
          )}
        </For>
      </nav>
      <div class="grow" />
      <button class="capture-btn" title={mini() ? "Quick capture (⇧⌘N)" : undefined} onClick={() => setCaptureOpen(true)}><G c="✦" /> <span class="lbl">Quick capture</span> <kbd>⇧⌘N</kbd></button>
      <Show when={!skinScheme()}>
        <div class="seg theme-seg">
          <button class={themePref() === "light" ? "on" : ""} onClick={() => setThemePref("light")}><G c="☀" /> Light</button>
          <button class={themePref() === "system" ? "on" : ""} onClick={() => setThemePref("system")}><G c="◐" /> Auto</button>
          <button class={themePref() === "dark" ? "on" : ""} onClick={() => setThemePref("dark")}><G c="☾" /> Dark</button>
        </div>
      </Show>
      <nav class="nav">{item("settings", "⚙", "Settings")}</nav>
    </aside>
  );
}
