import { createResource, For, Show } from "solid-js";
import { openMenu } from "./ui";
import { api } from "../lib/api";
import { today } from "../lib/dates";
import { dataVersion, go, openJournal, route, openCollection, setBuilderFor, setCaptureOpen, setPaletteOpen, setThemePref, skinScheme, themePref, vault, type View } from "../lib/store";
import { G } from "../components/Icon";

const soon: [string, string, string][] = [];

export default function Sidebar() {
  const [counts] = createResource(dataVersion, async () => {
    const [j, h, n] = await Promise.all([api.journalStats(today()), api.habitSummary(today()), api.noteCounts()]);
    return { entries: j.entries, habits: `${h.todayDone}/${h.todayDue}`, notes: n.total, inbox: n.byKind.fleeting ?? 0 };
  });
  const [modules] = createResource(dataVersion, () => api.modules());
  const item = (view: View, icon: string, label: string, count?: () => string | number | undefined) => (
    <a class={route().view === view ? "on" : ""} onClick={() => (view === "journal" ? openJournal() : go(view))}>
      <span class="ic"><G c={icon} /></span>{label}
      <Show when={count?.() !== undefined}><span class="cnt">{count!()}</span></Show>
    </a>
  );
  return (
    <aside class="side">
      <div class="vault-badge" title={vault()?.path}>
        <b>{(vault()?.name ?? "L")[0].toUpperCase()}</b>
        <div><div class="nm">{vault()?.name}</div><small>Local vault</small></div>
      </div>
      <button class="search-btn" onClick={() => setPaletteOpen(true)}><G c="⌕" /> <span>Search or run…</span><kbd>⌘K</kbd></button>
      <nav class="nav">
        {item("home", "⌂", "Home")}
        {item("journal", "✎", "Journal", () => counts()?.entries)}
        {item("notes", "◇", "Notes", () => counts()?.notes)}
        <Show when={counts()?.inbox}>
          <a class={route().view === "notes" && route().filter === "inbox" ? "on" : ""} style={{ "padding-left": "34px", "font-size": "12.5px" }} onClick={() => go("notes", { filter: "inbox" })}>
            <G c="📥" /> Inbox<span class="cnt">{counts()?.inbox}</span>
          </a>
        </Show>
        {item("habits", "◉", "Habits", () => counts()?.habits)}
        {item("calendar", "▦", "Calendar")}
        <div class="nav-h row" style={{ "padding-right": "4px" }}>Collections<button class="icon-btn spacer" style={{ width: "20px", height: "20px" }} title="New collection" onClick={() => setBuilderFor("__new")}><G c="＋" /></button></div>
        <For each={modules()}>
          {(m) => (
            <a class={route().view === "collection" && route().module === m.id ? "on" : ""} onClick={() => openCollection(m.id)}
              onContextMenu={(e) => openMenu(e, [{ label: "Edit collection…", icon: "⚙", action: () => setBuilderFor(m.id) }])}>
              <span class="ic">{m.icon}</span>{m.name}<span class="cnt">{m.count ?? 0}</span>
            </a>
          )}
        </For>
        <Show when={!modules()?.length}>
          <a onClick={() => setBuilderFor("__new")} class="faint"><span class="ic"><G c="＋" /></span>New collection</a>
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
      <button class="capture-btn" onClick={() => setCaptureOpen(true)}><G c="✦" /> Quick capture <kbd>⇧⌘N</kbd></button>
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
